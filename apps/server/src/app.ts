import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { MAX_IMAGE_BYTES, MAX_MARKDOWN_BYTES, type ApiErrorBody, type HealthDto } from '@truppermd/shared';
import type { AppContext } from './context.ts';
import { AppError } from './domain/errors.ts';
import { bookmarkRoutes } from './routes/bookmarks.ts';
import { documentRoutes } from './routes/documents.ts';
import { exportRoutes } from './routes/exports.ts';
import { imageRoutes } from './routes/images.ts';
import { versionRoutes } from './routes/versions.ts';

export interface AppOptions {
  /** Called after an export is enqueued (wakes the worker). */
  onEnqueue?: () => void;
  workerState?: () => HealthDto['worker'];
  logger?: boolean | object;
}

export async function buildApp(ctx: AppContext, opts: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    genReqId: () => crypto.randomUUID(),
    // JSON bodies carry whole markdown documents (+ overhead for JSON escaping).
    bodyLimit: MAX_MARKDOWN_BYTES * 2 + 64 * 1024,
    trustProxy: false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Milkdown/CodeMirror inject runtime styles.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'blob:', 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: false, // local http app; enable behind TLS
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 300, fields: 20 } });

  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id;
    const send = (status: number, code: string, message: string, details?: unknown) => {
      const body: ApiErrorBody = { error: { code, message, requestId, ...(details !== undefined ? { details } : {}) } };
      return reply.code(status).send(body);
    };
    if (err instanceof AppError) {
      if (err.headers) for (const [k, v] of Object.entries(err.headers)) reply.header(k, v);
      return send(err.status, err.code, err.message, err.details);
    }
    const e = err as { code?: string; statusCode?: number; message?: string };
    if (e.code === 'FST_REQ_FILE_TOO_LARGE' || e.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || e.statusCode === 413) {
      return send(413, 'too_large', 'Upload is too large');
    }
    if (e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || e.statusCode === 415) {
      return send(415, 'unsupported_media_type', 'Unsupported content type');
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return send(e.statusCode, 'bad_request', 'Invalid request');
    }
    req.log.error({ err }, 'unhandled error');
    return send(500, 'internal', 'Something went wrong on our side');
  });

  app.get('/health', async (): Promise<HealthDto> => ({
    status: 'ok',
    worker: opts.workerState?.() ?? 'embedded',
    queue: ctx.exports.activeCount(),
  }));

  documentRoutes(app, ctx);
  bookmarkRoutes(app, ctx);
  imageRoutes(app, ctx);
  versionRoutes(app, ctx);
  exportRoutes(app, ctx, opts.onEnqueue ?? (() => undefined));

  const dist = ctx.config.webDist;
  const hasWeb = fs.existsSync(path.join(dist, 'index.html'));
  if (hasWeb) {
    const assetsDir = path.join(dist, 'assets') + path.sep;
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: false,
      index: false,
      // We own Cache-Control: with wildcard:false every file gets its own route, which would
      // otherwise shadow /assets/* below and serve hashed bundles with a 1h max-age.
      cacheControl: false,
      // @fastify/static >=11 passes the Fastify reply (not the raw ServerResponse).
      setHeaders: (reply, file) => {
        const hashed = file.startsWith(assetsDir);
        const shell = path.basename(file) === 'index.html';
        reply.header('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : shell ? 'no-cache' : 'public, max-age=3600');
      },
    });
    app.get('/assets/*', async (req, reply) => {
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      // cacheControl:false — otherwise @fastify/static overwrites our header with its maxAge.
      return reply.sendFile((req.params as { '*': string })['*'], path.join(dist, 'assets'), { cacheControl: false });
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && hasWeb) {
      reply.header('Cache-Control', 'no-cache');
      return reply.type('text/html').sendFile('index.html', dist, { cacheControl: false });
    }
    const body: ApiErrorBody = { error: { code: 'not_found', message: 'Not found', requestId: req.id } };
    return reply.code(404).send(body);
  });

  return app;
}
