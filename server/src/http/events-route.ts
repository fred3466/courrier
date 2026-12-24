/** Flux temps réel (SSE) : GET /api/v1/events. */
import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';

const PING_MS = 25_000;
/** Client trop lent : au-delà de ce tampon on coupe, il se reconnectera et rechargera. */
const MAX_BUFFER = 4 * 1024 * 1024;

export function registerEventRoutes(app: FastifyInstance, ctx: AppContext): void {
  const open = new Set<ServerResponse>();

  app.get('/api/v1/events', (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': ok\n\n');
    open.add(res);
    const unsubscribe = ctx.bus.subscribe((event) => {
      if (res.writableLength > MAX_BUFFER) res.destroy();
      else res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const tokenId = request.auth?.tokenId;
    const ping = setInterval(() => {
      // Jeton supprimé entre-temps : le flux s'arrête aussi.
      if (tokenId && !ctx.tokens.exists(tokenId)) res.end();
      else res.write(': ping\n\n');
    }, PING_MS);
    const cleanup = (): void => {
      clearInterval(ping);
      unsubscribe();
      open.delete(res);
    };
    request.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.addHook('preClose', async () => {
    for (const res of open) res.end();
  });
}
