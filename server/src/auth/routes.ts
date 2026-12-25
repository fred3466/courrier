import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthStatus } from '@courrier/shared';
import type { AppContext } from '../context';
import { forbidden, invalid, unauthorized } from '../errors';
import { parseCookies, SESSION_COOKIE, type AuthIdentity } from './service';

declare module 'fastify' {
  interface FastifyRequest {
    /** Identité de la requête ; absente sur les routes publiques. */
    auth?: AuthIdentity;
  }
}

const PUBLIC_ROUTES = new Set(['GET /api/v1/auth/status', 'POST /api/v1/auth/setup', 'POST /api/v1/auth/login']);
/** Corps accepté sans authentification : un mot de passe, rien de plus. */
const PUBLIC_BODY_LIMIT = 8 * 1024;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Interdit aux jetons, quelle que soit leur portée : gérer les jetons et l'accès, et modifier les comptes
 * (changer l'hôte d'un compte ferait partir son mot de passe enregistré vers un autre serveur).
 */
function isReservedToOwner(method: string, route: string): boolean {
  if (/^\/api\/v1\/(?:tokens|auth)(?:\/|$)/.test(route)) return true;
  return !SAFE_METHODS.has(method) && ['/api/v1/accounts', '/api/v1/accounts/:id', '/api/v1/accounts/test', '/api/v1/accounts/discover'].includes(route);
}

function isSecure(request: FastifyRequest, ctx: AppContext): boolean {
  if (ctx.config.baseUrl?.startsWith('https://')) return true;
  const proto = request.headers['x-forwarded-proto'];
  return (Array.isArray(proto) ? proto[0] : proto)?.split(',')[0]?.trim() === 'https' || request.protocol === 'https';
}

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, ctx: AppContext, token: string | null): void {
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (isSecure(request, ctx)) attrs.push('Secure');
  if (token === null) attrs.push('Max-Age=0');
  else attrs.push(`Max-Age=${ctx.auth.sessionMaxAgeSeconds()}`);
  reply.header('Set-Cookie', `${SESSION_COOKIE}=${token === null ? '' : encodeURIComponent(token)}; ${attrs.join('; ')}`);
}

function sessionToken(request: FastifyRequest): string | undefined {
  return parseCookies(request.headers.cookie)[SESSION_COOKIE];
}

function clientKey(request: FastifyRequest): string {
  return request.ip || 'inconnu';
}

/** Garde d'accès de toute l'API + routes d'authentification. */
export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.addHook('onRequest', async (request) => {
    // La route retenue fait foi : le routeur décode l'URL, « /%61pi/v1/… » mène donc aussi à l'API.
    const url = request.url.split('?')[0] ?? '';
    const route = request.routeOptions.url ?? url;
    if (!route.startsWith('/api/') && !url.startsWith('/api/')) return;
    if (PUBLIC_ROUTES.has(`${request.method} ${route}`)) return;

    let identity: AuthIdentity | null = null;
    // Un jeton présenté explicitement l'emporte sur le cookie : il limite les droits.
    const bearer = /^bearer\s/i.test(request.headers.authorization ?? '');
    if (!bearer && ctx.auth.validateSession(sessionToken(request))) {
      identity = { kind: 'session', scopes: ['read', 'write'] };
      // Anti-CSRF : une requête de modification portée par le cookie doit venir de notre interface.
      if (!SAFE_METHODS.has(request.method) && request.headers['x-requested-with'] !== 'courrier') {
        throw forbidden('En-tête X-Requested-With: courrier requis.');
      }
    } else {
      for (const authenticate of ctx.auth.getAuthenticators()) {
        identity = await authenticate(request);
        if (identity) break;
      }
    }
    if (!identity) throw unauthorized();
    const needed = SAFE_METHODS.has(request.method) ? 'read' : 'write';
    if (!identity.scopes.includes(needed) && !(needed === 'read' && identity.scopes.includes('write'))) {
      throw forbidden('Ce jeton ne permet pas cette action.');
    }
    if (identity.kind === 'token' && isReservedToOwner(request.method, route)) {
      throw forbidden("Réservé à l'interface de Courrier : un jeton ne donne pas accès à cette route.");
    }
    request.auth = identity;
  });

  app.get('/api/v1/auth/status', async (request): Promise<AuthStatus> => {
    return {
      setupRequired: !ctx.auth.isSetup(),
      authenticated: ctx.auth.validateSession(sessionToken(request)),
      demo: ctx.config.demo,
      version: ctx.config.version,
    };
  });

  app.post('/api/v1/auth/setup', { bodyLimit: PUBLIC_BODY_LIMIT }, async (request, reply) => {
    if (ctx.auth.isSetup()) throw forbidden("Le mot de passe d'accès est déjà défini.");
    const body = (request.body ?? {}) as { password?: unknown };
    await ctx.auth.setup(body.password);
    setSessionCookie(request, reply, ctx, ctx.auth.createSession(request.headers['user-agent']));
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/login', { bodyLimit: PUBLIC_BODY_LIMIT }, async (request, reply) => {
    const body = (request.body ?? {}) as { password?: unknown };
    if (typeof body.password !== 'string') throw invalid('Mot de passe manquant.');
    await ctx.auth.login(body.password, clientKey(request));
    setSessionCookie(request, reply, ctx, ctx.auth.createSession(request.headers['user-agent']));
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    ctx.auth.destroySession(sessionToken(request));
    setSessionCookie(request, reply, ctx, null);
    return reply.code(204).send();
  });
}
