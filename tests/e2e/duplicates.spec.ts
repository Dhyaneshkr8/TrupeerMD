import { expect, test } from '@playwright/test';

/** The same screenshot pasted twice must be two independent images: editing one never changes the other. */
test('duplicate screenshot blocks are separated and edit independently', async ({ page }) => {
  const api = page.request;
  const docs = (await (await api.get('/api/documents')).json()) as { id: string; title: string }[];
  const sample = (await (await api.get(`/api/documents/${docs.find((d) => /SAML/.test(d.title))!.id}`)).json()) as { markdown: string };
  const sourceId = /\/api\/images\/([0-9a-f-]{36})/.exec(sample.markdown)![1]!;

  const doc = (await (await api.post('/api/documents', { data: { markdown: '# Duplicates' } })).json()) as { id: string; rev: number };
  const img = (await (await api.post(`/api/images/${sourceId}/clone`, { data: { documentId: doc.id } })).json()) as { id: string };
  const md = `# Duplicates\n\n![one](/api/images/${img.id})\n\nbetween\n\n![two](/api/images/${img.id})\n`;
  expect((await api.put(`/api/documents/${doc.id}`, { data: { markdown: md, baseRev: doc.rev } })).ok()).toBe(true);

  await page.goto(`/d/${doc.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  const ids = async () => {
    const m = ((await (await api.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;
    return [...m.matchAll(/\/api\/images\/([0-9a-f-]{36})/g)].map((x) => x[1]!);
  };
  await expect.poll(async () => new Set(await ids()).size, { timeout: 15_000 }).toBe(2);
  const [first, second] = await ids();
  expect(first).toBe(img.id);
  expect(second).not.toBe(img.id);

  const before = (await (await api.get(`/api/images/${first}`)).json()) as { rev: number; edits: { annotations: unknown[] } };
  const rect = { id: 'r1', type: 'rect', x: 10, y: 10, w: 80, h: 60, stroke: '#E5484D', strokeWidth: 4, fill: null };
  const saved = await api.put(`/api/images/${first}/edits`, { data: { edits: { version: 2, crop: null, annotations: [rect] }, baseRev: before.rev } });
  expect(saved.ok()).toBe(true);

  const other = (await (await api.get(`/api/images/${second}`)).json()) as { edits: { annotations: unknown[] } };
  expect(other.edits.annotations).toHaveLength(0);
});
