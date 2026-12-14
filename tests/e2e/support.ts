import type { APIRequestContext } from '@playwright/test';

/** The e2e server and its database are shared by every test: start bookmark tests from a clean slate. */
export async function resetBookmarks(request: APIRequestContext): Promise<void> {
  const res = (await (await request.get('/api/bookmarks')).json()) as {
    bookmarks: { documentId: string }[];
    groups: { id: string }[];
  };
  await Promise.all(res.bookmarks.map((b) => request.delete(`/api/documents/${b.documentId}/bookmark`)));
  await Promise.all(res.groups.map((g) => request.delete(`/api/bookmark-groups/${g.id}`)));
}
