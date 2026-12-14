import type { FastifyInstance } from 'fastify';
import { BookmarkGroupNameSchema, SetBookmarkSchema } from '@truppermd/shared';
import type { AppContext } from '../context.ts';
import { idOf, parse } from './util.ts';

export function bookmarkRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/bookmarks', async () => ctx.bookmarks.list());

  /** Bookmark a document, or move its bookmark to another group. */
  app.put('/api/documents/:id/bookmark', async (req) => ctx.bookmarks.set(idOf(req), parse(SetBookmarkSchema, req.body).groupId));
  app.delete('/api/documents/:id/bookmark', async (req) => ctx.bookmarks.remove(idOf(req)));

  app.post('/api/bookmark-groups', async (req, reply) =>
    reply.code(201).send(ctx.bookmarks.createGroup(parse(BookmarkGroupNameSchema, req.body).name)),
  );
  app.patch('/api/bookmark-groups/:id', async (req) => ctx.bookmarks.renameGroup(idOf(req), parse(BookmarkGroupNameSchema, req.body).name));
  app.delete('/api/bookmark-groups/:id', async (req) => ctx.bookmarks.deleteGroup(idOf(req)));
}

