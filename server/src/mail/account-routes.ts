import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { asObject } from '../http/validate';
import { discoverAccount } from './discover';

export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/api/v1/accounts/discover', async (request) => discoverAccount(asObject(request.body).email, ctx.net));

  app.post('/api/v1/accounts/test', async (request) => ctx.accounts.test(request.body));

  app.get('/api/v1/accounts', async () => ctx.accounts.list());

  app.post('/api/v1/accounts', async (request, reply) => reply.code(201).send(await ctx.accounts.create(request.body)));

  app.patch<{ Params: { id: string } }>('/api/v1/accounts/:id', async (request) => ctx.accounts.update(request.params.id, request.body));

  app.delete<{ Params: { id: string } }>('/api/v1/accounts/:id', async (request, reply) => {
    await ctx.accounts.remove(request.params.id);
    return reply.code(204).send();
  });

  app.post('/api/v1/accounts/sync', async (_request, reply) => {
    ctx.sync.request();
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/v1/accounts/:id/sync', async (request, reply) => {
    ctx.accounts.row(request.params.id);
    ctx.sync.request(request.params.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/api/v1/accounts/:id/folders', async (request) => ctx.accounts.folders(request.params.id));

  app.patch<{ Params: { id: string } }>('/api/v1/folders/:id', async (request) => ctx.accounts.updateFolder(request.params.id, request.body));
}
