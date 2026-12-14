import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../domain/errors.ts';

const IdParams = z.object({ id: z.string().uuid() });

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw badRequest(
      'Invalid request',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return r.data;
}

export const idOf = (req: FastifyRequest) => parse(IdParams, req.params).id;
