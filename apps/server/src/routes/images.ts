import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CloneImageSchema,
  ImageEditsSchema,
  MAX_IMAGE_BYTES,
  SaveEditsSchema,
  bucketWidth,
  visibleRect,
} from '@truppermd/shared';
import type { AppContext } from '../context.ts';
import { badRequest } from '../domain/errors.ts';
import { RasterCache } from '../render/baseRaster.ts';
import { idOf, parse } from './util.ts';

const RenderQuery = z.object({
  rev: z.coerce.number().int().min(1).optional(),
  w: z.coerce.number().int().min(16).max(10_000).optional(),
});

export function imageRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post('/api/documents/:id/images', async (req, reply) => {
    const documentId = idOf(req);
    ctx.docs.get(documentId);
    if (!req.isMultipart()) throw badRequest('Expected multipart/form-data with a file');
    const file = await req.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
    if (!file) throw badRequest('No file uploaded');
    const buf = await file.toBuffer();
    return reply.code(201).send(await ctx.images.ingest(documentId, buf));
  });

  app.get('/api/images/:id', async (req) => ctx.images.get(idOf(req)));

  /** Display/print raster: crop + redactions baked. Immutable per (id, rev, w). */
  app.get('/api/images/:id/render', async (req, reply) => {
    const id = idOf(req);
    const q = parse(RenderQuery, req.query);
    const rec = ctx.images.record(id);
    const rev = q.rev ?? rec.rev;
    const edits = ctx.images.edits(id, rev);
    const vis = visibleRect(edits, rec.width, rec.height);
    const w = bucketWidth(q.w, vis.w);
    const width = w < vis.w ? w : undefined;
    reply.header('Cache-Control', q.rev ? 'private, max-age=31536000, immutable' : 'no-cache');
    reply.header('X-Content-Type-Options', 'nosniff');
    if (RasterCache.isIdentity(rec, edits, width)) {
      return reply.type(rec.mime).send(await ctx.blobs.get(rec.blobSha));
    }
    const r = await ctx.rasters.get(rec, edits, width);
    return reply.type(r.mime).send(r.data);
  });

  /** Unredacted original. Only the annotator loads it (it needs the pixels to edit). */
  app.get('/api/images/:id/original', async (req, reply) => {
    const rec = ctx.images.record(idOf(req));
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.type(rec.mime).send(await ctx.blobs.get(rec.blobSha));
  });

  /**
   * Live redaction preview for UNSAVED edits (annotator). Returns the full, uncropped frame with
   * redactions baked exactly as export will bake them. Bounded width keeps it fast.
   */
  app.post('/api/images/:id/preview', async (req, reply) => {
    const id = idOf(req);
    const body = parse(z.object({ edits: ImageEditsSchema, w: z.number().int().min(64).max(4096).optional() }), req.body);
    const rec = ctx.images.record(id);
    const edits = { ...body.edits, crop: null };
    const width = bucketWidth(body.w ?? 2560, rec.width);
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    const r = await ctx.rasters.preview(rec, edits, width < rec.width ? width : undefined);
    return reply.type(r.mime).send(r.data);
  });

  app.put('/api/images/:id/edits', async (req) => {
    const id = idOf(req);
    const body = parse(SaveEditsSchema, req.body);
    const img = ctx.images.saveEdits(id, body.edits, body.baseRev, body.force ?? false);
    ctx.docs.touch(img.documentId);
    ctx.versions.snapshot(img.documentId, 'image-edit');
    return img;
  });

  app.post('/api/images/:id/clone', async (req, reply) => {
    const body = parse(CloneImageSchema, req.body);
    ctx.docs.get(body.documentId);
    return reply.code(201).send(ctx.images.clone(idOf(req), body.documentId));
  });
}
