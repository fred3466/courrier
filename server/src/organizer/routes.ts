import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { queryString } from '../http/validate';
import { parseAction } from '../mail/actions';

/** Conversations : socle (listes, détail, réglages, actions). Libellés, fusion, scission, liens : modules suivants. */
export function registerConversationRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/conversations', async (request) =>
    ctx.conversations.list({
      view: queryString(request.query, 'view') ?? 'inbox',
      sort: queryString(request.query, 'sort'),
      accountId: queryString(request.query, 'accountId'),
      q: queryString(request.query, 'q'),
      minPriority: queryString(request.query, 'minPriority'),
      cursor: queryString(request.query, 'cursor'),
      limit: queryString(request.query, 'limit'),
    }),
  );

  app.get<{ Params: { id: string } }>('/api/v1/conversations/:id', async (request) => ctx.conversations.detail(request.params.id));

  app.patch<{ Params: { id: string } }>('/api/v1/conversations/:id', async (request) => ctx.conversations.update(request.params.id, request.body));

  app.post<{ Params: { id: string } }>('/api/v1/conversations/:id/actions', async (request, reply) => {
    await ctx.actions.onConversation(request.params.id, parseAction(request.body));
    return reply.code(204).send();
  });
}
