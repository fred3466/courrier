import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { queryString } from '../http/validate';
import { openApiDocument } from './openapi';

type ById = { Params: { id: string } };

export function registerInteropRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Jetons : inaccessibles par jeton (garde d'accès, auth/routes.ts).
  app.get('/api/v1/tokens', async () => ctx.tokens.list());
  app.post('/api/v1/tokens', async (request) => ctx.tokens.create(request.body));
  app.delete<ById>('/api/v1/tokens/:id', async (request, reply) => {
    ctx.tokens.remove(request.params.id);
    return reply.code(204).send();
  });

  app.get('/api/v1/webhooks', async () => ctx.webhooks.list());
  app.post('/api/v1/webhooks', async (request) => ctx.webhooks.create(request.body));
  app.patch<ById>('/api/v1/webhooks/:id', async (request) => ctx.webhooks.update(request.params.id, request.body));
  app.delete<ById>('/api/v1/webhooks/:id', async (request, reply) => {
    ctx.webhooks.remove(request.params.id);
    return reply.code(204).send();
  });
  app.post<ById>('/api/v1/webhooks/:id/test', async (request) => ctx.webhooks.test(request.params.id));

  app.get('/api/v1/external-actions', async () => ctx.links.actions());
  app.post('/api/v1/external-actions', async (request) => ctx.links.createAction(request.body));
  app.patch<ById>('/api/v1/external-actions/:id', async (request) => ctx.links.updateAction(request.params.id, request.body));
  app.delete<ById>('/api/v1/external-actions/:id', async (request, reply) => {
    ctx.links.removeAction(request.params.id);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string; actionId: string } }>('/api/v1/conversations/:id/external-actions/:actionId', async (request) =>
    ctx.links.run(request.params.id, request.params.actionId),
  );

  app.post<ById>('/api/v1/conversations/:id/links', async (request) => ctx.links.add(request.params.id, request.body));
  app.delete<{ Params: { id: string; linkId: string } }>('/api/v1/conversations/:id/links/:linkId', async (request, reply) => {
    ctx.links.remove(request.params.id, request.params.linkId);
    return reply.code(204).send();
  });
  app.get('/api/v1/links', async (request) =>
    ctx.links.find({ app: queryString(request.query, 'app'), kind: queryString(request.query, 'kind'), externalId: queryString(request.query, 'externalId') }),
  );

  app.get('/api/v1/openapi.json', async () => openApiDocument(ctx.config));
}
