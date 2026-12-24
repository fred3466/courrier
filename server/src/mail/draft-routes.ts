import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { invalid } from '../errors';
import { queryString } from '../http/validate';

type WithId = { Params: { id: string } };

export function registerDraftRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/drafts', async () => ctx.drafts.list());
  app.get<WithId>('/api/v1/drafts/:id', async (request) => ctx.drafts.get(request.params.id));
  app.post('/api/v1/drafts/prepare', async (request) => ctx.drafts.prepare(request.body));
  app.post('/api/v1/drafts', async (request, reply) => reply.code(201).send(await ctx.drafts.create(request.body)));
  app.put<WithId>('/api/v1/drafts/:id', async (request) => ctx.drafts.update(request.params.id, request.body));
  app.delete<WithId>('/api/v1/drafts/:id', async (request, reply) => {
    await ctx.drafts.remove(request.params.id);
    return reply.code(204).send();
  });
  app.post<WithId>('/api/v1/drafts/:id/send', async (request, reply) => {
    await ctx.drafts.send(request.params.id);
    return reply.code(204).send();
  });
  app.post<WithId>('/api/v1/drafts/:id/attachments', async (request, reply) => {
    const file = request.isMultipart() ? await request.file() : undefined;
    if (!file) throw invalid('Fichier manquant (champ « file »).');
    const meta = await ctx.drafts.addAttachment(request.params.id, { filename: file.filename, contentType: file.mimetype || 'application/octet-stream', stream: file.file });
    return reply.code(201).send(meta);
  });
  app.delete<{ Params: { id: string; attachmentId: string } }>('/api/v1/drafts/:id/attachments/:attachmentId', async (request, reply) => {
    await ctx.drafts.removeAttachment(request.params.id, request.params.attachmentId);
    return reply.code(204).send();
  });
  app.get('/api/v1/contacts', async (request) => ctx.contacts.search(queryString(request.query, 'q') ?? ''));
}
