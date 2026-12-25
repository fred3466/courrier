/** Fabrique de l'application : testable sans port (`app.inject`). */
import multipart from '@fastify/multipart';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { registerAuthRoutes } from './auth/routes';
import type { Config } from './config';
import { createContext, type AppContext, type ContextDeps } from './context';
import { ApiError } from './errors';
import { registerEventRoutes } from './http/events-route';
import { registerWeb } from './http/web';
import { registerAccountRoutes } from './mail/account-routes';
import { registerDraftRoutes } from './mail/draft-routes';
import { registerMessageRoutes } from './mail/message-routes';
import { registerInteropRoutes } from './interop/routes';
import { registerPushRoutes } from './notify/routes';
import { registerConversationRoutes, registerLabelRoutes, registerRuleRoutes } from './organizer/routes';
import { repairIndex } from './organizer/search';
import { registerOverviewRoutes } from './overview/routes';
import { registerSettingsRoutes } from './settings/routes';
import { errorMessage, toIso, withTimeout } from './util';

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
}

/** Modules de l'API : pour en ajouter un, écrire `registerXxxRoutes(app, ctx)` et l'inscrire ici. */
const MODULES: Array<(app: FastifyInstance, ctx: AppContext) => void> = [
  registerAuthRoutes, // en premier : pose la garde d'accès
  registerEventRoutes,
  registerAccountRoutes,
  registerMessageRoutes,
  registerDraftRoutes,
  registerConversationRoutes,
  registerLabelRoutes,
  registerRuleRoutes,
  registerPushRoutes,
  registerInteropRoutes,
  registerSettingsRoutes,
  registerOverviewRoutes,
];

/** Journal brut des consultations : deux ans. */
const VIEW_EVENTS_MS = 730 * 86_400_000;

const MAX_UPLOAD = 40 * 1024 * 1024;

export async function buildApp(config: Config, deps: ContextDeps = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel, ...(config.logFile ? { file: config.logFile } : {}) },
    // Derrière un tunnel ou un mandataire local, l'adresse du client vient de X-Forwarded-For.
    trustProxy: 'loopback, linklocal, uniquelocal',
    bodyLimit: 12 * 1024 * 1024,
    forceCloseConnections: true,
    // Une ligne par requête noierait le journal, et y laisserait les mots cherchés dans le courrier.
    logController: new LogController({ disableRequestLogging: !['debug', 'trace'].includes(config.logLevel) }),
  });
  const ctx = createContext(config, app.log, deps);
  app.decorate('ctx', ctx);

  app.setErrorHandler((err: unknown, request, reply) => {
    if (reply.sent) return;
    if (err instanceof ApiError) return void reply.code(err.status).send(err.toBody());
    const status = (err as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const message = status === 413 ? 'Contenu trop volumineux.' : status === 415 ? 'Type de contenu non pris en charge.' : 'Requête invalide.';
      return void reply.code(status).send(new ApiError(status, 'invalid', message).toBody());
    }
    request.log.error({ err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined }, 'erreur interne');
    void reply.code(500).send(new ApiError(500, 'internal', 'Erreur interne du serveur.').toBody());
  });

  // Une requête sans corps mais annoncée en JSON (POST d'action) est acceptée.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const text = body as string;
    if (text.trim() === '') return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new ApiError(400, 'invalid', 'JSON invalide.'));
    }
  });

  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1 } });
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) if (method !== 'HEAD' && route.url.startsWith('/api/')) ctx.routes.push({ method, url: route.url });
  });
  for (const register of MODULES) register(app, ctx);
  await registerWeb(app, ctx);

  if (config.password) await ctx.auth.enforcePassword(config.password);
  ctx.auth.purgeExpiredSessions();
  ctx.drafts.recover();
  ctx.db.prepare("UPDATE accounts SET state = 'idle' WHERE state = 'syncing'").run();
  ctx.bodies.purgeCache();
  ctx.notifications.keys();
  if (repairIndex(ctx.db)) app.log.info('index de recherche reconstruit');
  const purgeHistory = (): void => {
    ctx.notifications.purge();
    ctx.db.prepare('DELETE FROM view_events WHERE at < ?').run(toIso(ctx.now() - VIEW_EVENTS_MS));
  };
  purgeHistory();
  const daily = setInterval(() => {
    ctx.auth.purgeExpiredSessions();
    ctx.bodies.purgeCache();
    purgeHistory();
  }, 86_400_000);
  daily.unref();

  app.addHook('onClose', async () => {
    clearInterval(daily);
    ctx.drafts.stop();
    ctx.overview.stop();
    ctx.labels.stop();
    ctx.rules.stop();
    ctx.webhooks.stop();
    ctx.links.stop();
    await ctx.sync.stop();
    await withTimeout(Promise.all([ctx.rules.idle(), ctx.notifications.idle()]), 3000).catch(() => {});
    await withTimeout(ctx.drafts.idle(), 3000).catch(() => {});
    ctx.db.close();
  });
  return app;
}
