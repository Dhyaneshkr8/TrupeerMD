import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { CreateExportSchema } from '@truppermd/shared';
import type { AppContext } from '../context.ts';
import { idOf, parse } from './util.ts';

/** An unpaired UTF-16 surrogate makes encodeURIComponent throw (a 500 on download). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function contentDisposition(title: string, ext = 'pdf'): string {
  // Cut by code point (a sliced emoji is a lone surrogate, which encodeURIComponent rejects).
  const cleaned = (title || 'document').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim();
  const base = Array.from(cleaned).slice(0, 120).join('').trim().replace(LONE_SURROGATE, '\uFFFD') || 'document';
  const ascii = base.replace(/[^\x20-\x7e]/g, '_');
  // RFC 5987 attr-char excludes ' ( ) * which encodeURIComponent leaves alone.
  const star = encodeURIComponent(base).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${star}.${ext}`;
}

export function exportRoutes(app: FastifyInstance, ctx: AppContext, onEnqueue: () => void) {
  app.post('/api/documents/:id/exports', async (req, reply) => {
    const body = parse(CreateExportSchema, req.body ?? {});
    const job = ctx.exports.request(idOf(req), body.pageSize, body.rev, body.pages);
    if (job.status === 'queued') onEnqueue();
    return reply.code(202).send(job);
  });

  app.get('/api/documents/:id/exports', async (req) => ctx.exports.list(idOf(req), 10));

  app.get('/api/exports/:id', async (req) => ctx.exports.get(idOf(req)));

  app.post('/api/exports/:id/retry', async (req, reply) => {
    const job = ctx.exports.retry(idOf(req));
    onEnqueue();
    return reply.code(202).send(job);
  });

  app.get('/api/exports/:id/file', async (req, reply) => {
    const { path, title } = ctx.exports.filePath(idOf(req));
    reply.header('Content-Disposition', contentDisposition(title));
    reply.header('Cache-Control', 'private, max-age=3600');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.type('application/pdf').send(fs.createReadStream(path));
  });
}
