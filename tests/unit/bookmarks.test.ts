import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../../apps/server/src/app.ts';
import { makeCtx, type TestCtx } from '../helpers.ts';

let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => {
  t = makeCtx();
  app = await buildApp(t.ctx, {});
});
afterEach(async () => {
  await app.close();
  t.cleanup();
});

const mk = async (markdown: string) =>
  ((await app.inject({ method: 'POST', url: '/api/documents', payload: { markdown } })).json() as { id: string }).id;

test('bookmark, group, move, and ungroup on group delete', async () => {
  const a = await mk('# A\n');
  const b = await mk('# B\n');
  const grp = (await app.inject({ method: 'POST', url: '/api/bookmark-groups', payload: { name: '  Reading  ' } })).json() as { id: string; name: string };
  expect(grp.name).toBe('Reading');

  await app.inject({ method: 'PUT', url: `/api/documents/${a}/bookmark`, payload: { groupId: null } });
  await app.inject({ method: 'PUT', url: `/api/documents/${b}/bookmark`, payload: { groupId: grp.id } });
  let list = (await app.inject('/api/bookmarks')).json() as { groups: unknown[]; bookmarks: { documentId: string; groupId: string | null }[] };
  expect(list.bookmarks.find((x) => x.documentId === a)?.groupId).toBeNull();
  expect(list.bookmarks.find((x) => x.documentId === b)?.groupId).toBe(grp.id);

  // move a into the group (still one bookmark per document)
  await app.inject({ method: 'PUT', url: `/api/documents/${a}/bookmark`, payload: { groupId: grp.id } });
  list = (await app.inject('/api/bookmarks')).json();
  expect(list.bookmarks).toHaveLength(2);
  expect(list.bookmarks.every((x) => x.groupId === grp.id)).toBe(true);

  // deleting the group keeps the bookmarks at the top level
  expect((await app.inject({ method: 'DELETE', url: `/api/bookmark-groups/${grp.id}` })).statusCode).toBe(200);
  list = (await app.inject('/api/bookmarks')).json();
  expect(list.groups).toHaveLength(0);
  expect(list.bookmarks.map((x) => x.groupId)).toEqual([null, null]);

  // unknown group, blank name, deleted docs
  expect((await app.inject({ method: 'PUT', url: `/api/documents/${a}/bookmark`, payload: { groupId: crypto.randomUUID() } })).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: '/api/bookmark-groups', payload: { name: '   ' } })).statusCode).toBe(400);
  await app.inject({ method: 'DELETE', url: `/api/documents/${a}` });
  list = (await app.inject('/api/bookmarks')).json();
  expect(list.bookmarks.map((x) => x.documentId)).toEqual([b]);

  await app.inject({ method: 'DELETE', url: `/api/documents/${b}/bookmark` });
  expect(((await app.inject('/api/bookmarks')).json() as { bookmarks: unknown[] }).bookmarks).toHaveLength(0);
});

test('duplicate makes an independent “… copy”', async () => {
  const id = await mk('# Plan\n\nBody\n');
  const r = await app.inject({ method: 'POST', url: `/api/documents/${id}/duplicate` });
  expect(r.statusCode).toBe(201);
  const copy = r.json() as { id: string; title: string; markdown: string };
  expect(copy.id).not.toBe(id);
  expect(copy.title).toBe('Plan copy');
  expect(copy.markdown).toBe('# Plan\n\nBody\n');
  const list = (await app.inject('/api/documents')).json() as { id: string }[];
  expect(list.map((d) => d.id)).toEqual(expect.arrayContaining([id, copy.id]));
});
