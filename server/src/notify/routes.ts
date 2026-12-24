import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';

export function registerPushRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/push/public-key', async () => ({ publicKey: ctx.notifications.keys().publicKey }));

  app.post('/api/v1/push/subscriptions', async (request, reply) => {
    ctx.notifications.subscribe(request.body, request.headers['user-agent']);
    return reply.code(204).send();
  });

  app.delete('/api/v1/push/subscriptions', async (request, reply) => {
    ctx.notifications.unsubscribe(request.body);
    return reply.code(204).send();
  });

  app.post('/api/v1/push/test', async (request, reply) => {
    await ctx.notifications.test(request.body);
    return reply.code(204).send();
  });
}
