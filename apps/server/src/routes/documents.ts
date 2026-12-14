import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SEARCH_MAX_QUERY, CopyDocumentSchema, CreateDocumentSchema, RenameDocumentSchema, SaveDocumentSchema } from '@truppermd/shared';
import type { AppContext } from '../context.ts';
import { badRequest } from '../domain/errors.ts';
import { newZipBudget, readZip, type Bundle, safeBundlePath, ZIP_LIMITS } from '../domain/importer.ts';
import { contentDisposition } from './exports.ts';
import { idOf, parse } from './util.ts';

export function documentRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/documents', async () => ctx.docs.list());

  app.post('/api/documents', async (req, reply) => {
    const body = parse(CreateDocumentSchema, req.body ?? {});
    const doc = ctx.docs.create(body.markdown);
    if (body.markdown) ctx.versions.snapshot(doc.id, 'import', { doc, description: 'Created' });
    return reply.code(201).send(doc);
  });

  app.get('/api/documents/:id', async (req) => ctx.docs.get(idOf(req)));

  app.put('/api/documents/:id', async (req) => {
    const id = idOf(req);
    const body = parse(SaveDocumentSchema, req.body);
    const doc = ctx.docs.save(id, body.markdown, body.baseRev, body.force ?? false, () => {
      // Forced overwrite of a newer server state: keep that state recoverable in history.
      ctx.versions.snapshot(id, 'conflict', { description: 'Saved before an overwrite from another tab' });
    });
    ctx.versions.maybeAutoSnapshot(id);
    return doc;
  });

  app.patch('/api/documents/:id', async (req) => {
    const body = parse(RenameDocumentSchema, req.body);
    return ctx.docs.rename(idOf(req), body.title);
  });

  app.delete('/api/documents/:id', async (req, reply) => {
    ctx.docs.softDelete(idOf(req));
    return reply.code(204).send();
  });

  app.post('/api/documents/:id/undelete', async (req) => {
    const id = idOf(req);
    ctx.docs.restoreDeleted(id);
    return ctx.docs.get(id);
  });

  app.post('/api/documents/:id/copy', async (req, reply) => {
    const body = parse(CopyDocumentSchema, req.body ?? {});
    return reply.code(201).send(ctx.versions.copy(idOf(req), body.versionId));
  });

  /** Obsidian-style Duplicate: a full copy (images cloned) named “<name> copy”. */
  app.post('/api/documents/:id/duplicate', async (req, reply) => {
    const id = idOf(req);
    // One transaction: the copy never exists, even briefly, under the wrong name.
    const renamed = ctx.db
      .transaction(() => {
        const source = ctx.docs.get(id);
        const copy = ctx.versions.copy(id);
        return ctx.docs.rename(copy.id, `${source.title} copy`);
      })
      .immediate();
    return reply.code(201).send(renamed);
  });

  /**
   * Download a document as markdown (`format=md`, image links point at `images/…`) or as a .zip
   * with the images alongside (`format=zip`, the default). Re-importable by /api/import.
   */
  app.get('/api/documents/:id/export', async (req, reply) => {
    const { format } = parse(z.object({ format: z.enum(['md', 'zip']).default('zip') }), req.query);
    const id = idOf(req);
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
    if (format === 'md') {
      const f = ctx.bundles.markdownFile(id);
      return reply
        .header('Content-Disposition', contentDisposition(f.filename.replace(/\.md$/, ''), 'md'))
        .type('text/markdown; charset=utf-8')
        .send(f.text);
    }
    const f = ctx.bundles.documentZip(id);
    return reply.header('Content-Disposition', contentDisposition(f.filename.replace(/\.zip$/, ''), 'zip')).type('application/zip').send(f.stream);
  });

  /** Full-text search across document titles and bodies. */
  app.get('/api/search', async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(SEARCH_MAX_QUERY) }), req.query);
    return ctx.search.search(q);
  });

  /** Every document as one .zip (a folder per document). */
  app.get('/api/export/all', async (_req, reply) => {
    const f = ctx.bundles.allZip();
    return reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', contentDisposition(f.filename.replace(/\.zip$/, ''), 'zip'))
      .type('application/zip')
      .send(f.stream);
  });

  /** Import a .zip bundle, or several files (markdown + images, e.g. a folder via webkitdirectory). */
  app.post('/api/import', async (req, reply) => {
    if (!req.isMultipart()) throw badRequest('Expected multipart/form-data');
    const bundle: Bundle = new Map();
    const budget = newZipBudget();
    for await (const part of req.files({ limits: { fileSize: ZIP_LIMITS.maxTotalBytes, files: ZIP_LIMITS.maxEntries } })) {
      const buf = await part.toBuffer();
      if (/\.zip$/i.test(part.filename)) {
        for (const [k, v] of await readZip(buf, budget)) bundle.set(k, v);
        continue;
      }
      budget.remaining -= buf.byteLength;
      if (budget.remaining < 0) throw badRequest('Import is too large');
      const name = safeBundlePath(part.filename);
      if (name) bundle.set(name, buf);
    }
    const result = await ctx.importer.importBundle(bundle);
    return reply.code(201).send(result);
  });
}
