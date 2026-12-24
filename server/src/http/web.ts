/** Sert l'interface construite, avec repli SPA et en-têtes de sécurité. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { notFound } from '../errors';

/** Empreintes CSP des scripts écrits dans index.html (aucun autre script en ligne n'est accepté). */
function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${createHash('sha256').update(m[1] ?? '').digest('base64')}'`);
}

export async function registerWeb(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const index = path.join(ctx.config.webDir, 'index.html');
  const available = fs.existsSync(index);
  let csp = '';
  if (available) {
    const hashes = inlineScriptHashes(fs.readFileSync(index, 'utf8'));
    // L'iframe des courriers (srcdoc) hérite de cette politique : d'où les images https et les styles en ligne.
    csp = [
      "default-src 'self'",
      `script-src 'self' ${hashes.join(' ')}`.trim(),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https: http:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "worker-src 'self'",
      "frame-src 'self' blob: data:",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
    await app.register(fastifyStatic, {
      root: ctx.config.webDir,
      wildcard: false,
      index: false,
      cacheControl: false,
      setHeaders: (res, file) => {
        // Les fichiers de Vite portent une empreinte dans leur nom ; le reste doit rester frais.
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  } else {
    ctx.log.info({ webDir: ctx.config.webDir }, 'interface non construite : seule l’API est servie');
  }

  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    if (!request.url.startsWith('/api/')) {
      if (csp) reply.header('Content-Security-Policy', csp);
      reply.header('X-Frame-Options', 'DENY');
    } else if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
  });

  app.setNotFoundHandler(async (request, reply) => {
    const url = request.url.split('?')[0] ?? '';
    const isPage = (request.method === 'GET' || request.method === 'HEAD') && !url.startsWith('/api/') && !/\.[a-z0-9]{2,8}$/i.test(url);
    if (available && isPage) return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(fs.createReadStream(index));
    const err = notFound('Page');
    return reply.code(404).send(err.toBody());
  });
}
