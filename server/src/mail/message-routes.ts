import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { queryString } from '../http/validate';
import { parseAction } from './actions';

/** Types que le navigateur peut afficher sans risque ; tout le reste se télécharge. */
const INLINE_TYPES = /^(?:image\/(?:png|jpe?g|gif|webp|bmp|avif)|application\/pdf|text\/plain|audio\/[\w.+-]+|video\/[\w.+-]+)$/;

export function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function registerMessageRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/v1/messages', async (request) =>
    ctx.messages.list({
      view: queryString(request.query, 'view') ?? 'inbox',
      accountId: queryString(request.query, 'accountId'),
      q: queryString(request.query, 'q'),
      cursor: queryString(request.query, 'cursor'),
      limit: queryString(request.query, 'limit'),
    }),
  );

  app.get<{ Params: { id: string } }>('/api/v1/messages/:id', async (request) => {
    const flag = queryString(request.query, 'remoteImages');
    return ctx.messages.detail(request.params.id, { remoteImages: flag === '1' || flag === 'true' });
  });

  app.post<{ Params: { id: string } }>('/api/v1/messages/:id/actions', async (request, reply) => {
    await ctx.actions.onMessage(request.params.id, parseAction(request.body));
    return reply.code(204).send();
  });

  // `?inline=1` : affichage dans le navigateur, pour les types sans danger.
  app.get<{ Params: { id: string; attachmentId: string } }>('/api/v1/messages/:id/attachments/:attachmentId', async (request, reply) => {
    const { path, meta } = await ctx.bodies.attachment(request.params.id, request.params.attachmentId);
    const inline = queryString(request.query, 'inline') === '1' && INLINE_TYPES.test(meta.contentType);
    const stat = await fs.promises.stat(path);
    void reply
      .header('Content-Type', INLINE_TYPES.test(meta.contentType) ? (meta.contentType === 'text/plain' ? 'text/plain; charset=utf-8' : meta.contentType) : 'application/octet-stream')
      .header('Content-Length', stat.size)
      .header('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', meta.filename))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox")
      .header('Cache-Control', 'private, max-age=86400');
    return reply.send(fs.createReadStream(path));
  });
}
