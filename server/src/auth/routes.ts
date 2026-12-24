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
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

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
    const url = request.url.split('?')[0] ?? '';
    if (!url.startsWith('/api/')) return;
    if (PUBLIC_ROUTES.has(`${request.method} ${url}`)) return;

    let identity: AuthIdentity | null = null;
    if (ctx.auth.validateSession(sessionToken(request))) {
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

  app.post('/api/v1/auth/setup', async (request, reply) => {
    if (ctx.auth.isSetup()) throw forbidden("Le mot de passe d'accès est déjà défini.");
    const body = (request.body ?? {}) as { password?: unknown };
    await ctx.auth.setPassword(body.password);
    setSessionCookie(request, reply, ctx, ctx.auth.createSession(request.headers['user-agent']));
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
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
