import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateVersionSchema } from '@truppermd/shared';
import type { AppContext } from '../context.ts';
import { idOf, parse } from './util.ts';

const ListQuery = z.object({ named: z.enum(['true', 'false']).optional() });
const LabelBody = z.object({
  label: z.string().trim().max(120).nullable(),
  description: z.string().trim().max(500).nullable().optional(),
});

export function versionRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/documents/:id/versions', async (req) => {
    const id = idOf(req);
    ctx.docs.get(id);
    const q = parse(ListQuery, req.query);
    const all = ctx.versions.list(id);
    return q.named === 'true' ? all.filter((v) => v.label) : all;
  });

  app.post('/api/documents/:id/versions', async (req, reply) => {
    const id = idOf(req);
    const body = parse(CreateVersionSchema, req.body);
    const v = ctx.versions.snapshot(id, 'manual', { label: body.label, description: body.description });
    return reply.code(201).send(v);
  });

  app.get('/api/versions/:id', async (req) => {
    const id = idOf(req);
    return ctx.versions.get(ctx.versions.documentOf(id), id);
  });

  app.patch('/api/versions/:id', async (req) => {
    const id = idOf(req);
    const body = parse(LabelBody, req.body);
    return ctx.versions.label(ctx.versions.documentOf(id), id, body.label || null, body.description);
  });

  app.post('/api/versions/:id/restore', async (req) => {
    const id = idOf(req);
    return ctx.versions.restore(ctx.versions.documentOf(id), id);
  });
}
