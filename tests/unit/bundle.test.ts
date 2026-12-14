import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../apps/server/src/app.ts';
import { readZip } from '../../apps/server/src/domain/importer.ts';
import { fileSlug } from '../../apps/server/src/domain/bundle.ts';
import { makeCtx, multipart, noisePng, type TestCtx } from '../helpers.ts';

let t: TestCtx;
let app: FastifyInstance;
beforeEach(async () => {
  t = makeCtx();
  app = await buildApp(t.ctx, {});
});
afterEach(async () => {
  await app.close();
  t.cleanup();
});

const json = (r: { body: string }) => JSON.parse(r.body);
async function docWithImage(title: string, withAnnotation = false) {
  const doc = json(await app.inject({ method: 'POST', url: '/api/documents', payload: { markdown: `# ${title}\n` } }));
  const png = await noisePng(300, 200);
  const mp = multipart([{ filename: 'shot.png', contentType: 'image/png', data: png }]);
  const up = json(await app.inject({ method: 'POST', url: `/api/documents/${doc.id}/images`, payload: mp.payload, headers: mp.headers }));
  if (withAnnotation) {
    await app.inject({
      method: 'PUT',
      url: `/api/images/${up.id}/edits`,
      payload: { baseRev: up.rev, edits: { version: 2, crop: null, annotations: [{ id: 'r1', type: 'rect', x: 20, y: 20, w: 100, h: 80, stroke: '#ff0000', strokeWidth: 8, fill: null }] } },
    });
  }
  const md = `# ${title}\n\n![the shot](/api/images/${up.id})\n\nAgain ![](/api/images/${up.id})\n\n![ext](https://example.com/a.png)\n`;
  await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: { markdown: md, baseRev: doc.rev } });
  return { id: doc.id as string, imageId: up.id as string };
}

describe('export bundles', () => {
  test('slugs are filesystem safe', () => {
    expect(fileSlug('Q3 plan: draft/2?')).toBe('Q3 plan- draft-2');
    expect(fileSlug('  ..  ')).toBe('document');
    expect(fileSlug('a'.repeat(200)).length).toBeLessThanOrEqual(80);
  });

  test('markdown download rewrites image links to images/ and leaves external ones', async () => {
    const { id } = await docWithImage('My Doc');
    const r = await app.inject(`/api/documents/${id}/export?format=md`);
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-type'])).toContain('text/markdown');
    expect(String(r.headers['content-disposition'])).toContain('My Doc.md');
    expect(r.body).toContain('![the shot](images/image-1.png)');
    expect(r.body).toContain('![](images/image-1.png)'); // same image → same file
    expect(r.body).toContain('https://example.com/a.png');
    expect(r.body).not.toContain('/api/images/');
  });

  test('zip has the .md and the flattened image, and re-imports as an equivalent document', async () => {
    const { id } = await docWithImage('Round Trip', true);
    const r = await app.inject(`/api/documents/${id}/export`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    const bundle = await readZip(r.rawPayload);
    expect([...bundle.keys()].sort()).toEqual(['Round Trip.md', 'images/image-1.png']);
    // The annotation is burned into the exported pixels (red stroke present).
    const { data, info } = await sharp(bundle.get('images/image-1.png')!).raw().toBuffer({ resolveWithObject: true });
    let red = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i]! > 220 && data[i + 1]! < 40 && data[i + 2]! < 40) red++;
    expect(red).toBeGreaterThan(200);
    // Import it back.
    const mp = multipart([{ filename: 'bundle.zip', contentType: 'application/zip', data: r.rawPayload }]);
    const imp = await app.inject({ method: 'POST', url: '/api/import', payload: mp.payload, headers: mp.headers });
    expect(imp.statusCode).toBe(201);
    const back = json(imp);
    expect(back.missing).toEqual([]);
    expect(back.documents).toHaveLength(1);
    expect(back.documents[0].markdown).toMatch(/!\[the shot\]\(\/api\/images\/[0-9a-f-]{36}\)/);
  });

  test('redactions are baked into exported images, never the original pixels', async () => {
    const { id, imageId } = await docWithImage('Secret');
    const dto = json(await app.inject(`/api/images/${imageId}`));
    await app.inject({ method: 'PUT', url: `/api/images/${imageId}/edits`, payload: { baseRev: dto.rev, edits: { version: 2, crop: null, annotations: [{ id: 'x', type: 'redact', x: 0, y: 0, w: 300, h: 200, mode: 'blackout', strength: 2 }] } } });
    const bundle = await readZip((await app.inject(`/api/documents/${id}/export`)).rawPayload);
    const { data } = await sharp(bundle.get('images/image-1.png')!).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(Math.max(...data.subarray(0, 3000))).toBeLessThan(40);
  });

  test('export all: folder per document with unique names; bad format → 400; unknown doc → 404', async () => {
    await docWithImage('Same');
    await docWithImage('Same');
    const all = await app.inject('/api/export/all');
    expect(all.headers['content-type']).toBe('application/zip');
    const names = [...(await readZip(all.rawPayload)).keys()].sort();
    expect(names).toEqual(['Same 2/Same 2.md', 'Same 2/images/image-1.png', 'Same/Same.md', 'Same/images/image-1.png']);
    expect((await app.inject(`/api/documents/00000000-0000-4000-8000-000000000000/export`)).statusCode).toBe(404);
    expect((await app.inject(`/api/documents/00000000-0000-4000-8000-000000000000/export?format=exe`)).statusCode).toBe(400);
    // The whole archive re-imports (both documents).
    const mp = multipart([{ filename: 'all.zip', contentType: 'application/zip', data: all.rawPayload }]);
    const imp = json(await app.inject({ method: 'POST', url: '/api/import', payload: mp.payload, headers: mp.headers }));
    expect(imp.documents).toHaveLength(2);
  });
});
