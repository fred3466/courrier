import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { queryString } from '../http/validate';
import { parseAction } from '../mail/actions';

type ById = { Params: { id: string } };
type ByLabel = { Params: { id: string; labelId: string } };

/** Conversations : listes, détail, réglages, actions, consultations, libellés, regroupement à la main. */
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

  app.post<ById>('/api/v1/conversations/:id/view', async (request, reply) => {
    ctx.grouping.recordView(request.params.id);
    return reply.code(204).send();
  });

  app.put<ByLabel>('/api/v1/conversations/:id/labels/:labelId', async (request) => ctx.labels.addToConversation(request.params.id, request.params.labelId));
  app.delete<ByLabel>('/api/v1/conversations/:id/labels/:labelId', async (request) => ctx.labels.removeFromConversation(request.params.id, request.params.labelId));

  app.post('/api/v1/conversations/merge', async (request) => ctx.grouping.merge(request.body));
  app.post<ById>('/api/v1/conversations/:id/split', async (request) => ctx.grouping.split(request.params.id, request.body));
  app.post<ById>('/api/v1/messages/:id/conversation', async (request) => ctx.grouping.moveMessage(request.params.id, request.body));

  app.put<ByLabel>('/api/v1/messages/:id/labels/:labelId', async (request, reply) => {
    ctx.labels.addToMessage(request.params.id, request.params.labelId);
    return reply.code(204).send();
  });
  app.delete<ByLabel>('/api/v1/messages/:id/labels/:labelId', async (request, reply) => {
    ctx.labels.removeFromMessage(request.params.id, request.params.labelId);
    return reply.code(204).send();
  });
}

export function registerLabelRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/labels', async () => ctx.labels.list());
  app.post('/api/v1/labels', async (request) => ctx.labels.create(request.body));
  app.patch<ById>('/api/v1/labels/:id', async (request) => ctx.labels.update(request.params.id, request.body));
  app.delete<ById>('/api/v1/labels/:id', async (request, reply) => {
    ctx.labels.remove(request.params.id);
    return reply.code(204).send();
  });
  app.post<ById>('/api/v1/labels/:id/view', async (request, reply) => {
    ctx.labels.recordView(request.params.id);
    return reply.code(204).send();
  });
  app.post('/api/v1/labels/reorder', async (request, reply) => {
    ctx.labels.reorder(request.body);
    return reply.code(204).send();
  });
}

export function registerRuleRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/rules', async () => ctx.rules.list());
  app.post('/api/v1/rules', async (request) => ctx.rules.create(request.body));
  app.patch<ById>('/api/v1/rules/:id', async (request) => ctx.rules.update(request.params.id, request.body));
  app.delete<ById>('/api/v1/rules/:id', async (request, reply) => {
    ctx.rules.remove(request.params.id);
    return reply.code(204).send();
  });
  app.post('/api/v1/rules/reorder', async (request, reply) => {
    ctx.rules.reorder(request.body);
    return reply.code(204).send();
  });
  app.post('/api/v1/rules/preview', async (request) => ctx.rules.preview(request.body));
  app.post<ById>('/api/v1/rules/:id/apply', async (request) => ctx.rules.apply(request.params.id));
  app.post('/api/v1/rules/suggest', async (request) => ctx.rules.suggest(request.body));
}
