import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { MAX_IMAGE_BYTES, MAX_MARKDOWN_BYTES, type ImageEdits } from '@truppermd/shared';
import { buildApp } from '../../apps/server/src/app.ts';
import { contentDisposition } from '../../apps/server/src/routes/exports.ts';
import { makeCtx, makeZip, multipart, noisePng, type TestCtx } from '../helpers.ts';

let t: TestCtx;
let app: FastifyInstance;
let pokes = 0;
beforeEach(async () => {
  t = makeCtx({ maxQueuedExports: 3 });
  pokes = 0;
  app = await buildApp(t.ctx, { onEnqueue: () => pokes++ });
});
afterEach(async () => {
  await app.close();
  t.cleanup();
});

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const json = (r: { body: string }) => JSON.parse(r.body);
const expectError = (r: { statusCode: number; body: string; headers: Record<string, unknown> }, status: number, code?: string) => {
  expect(r.statusCode).toBe(status);
  expect(String(r.headers['content-type'])).toContain('application/json');
  const b = json(r);
  expect(Object.keys(b)).toEqual(['error']);
  expect(typeof b.error.code).toBe('string');
  expect(typeof b.error.message).toBe('string');
  expect(b.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
  if (code) expect(b.error.code).toBe(code);
  return b.error;
};

async function createDoc(markdown = '# Hello\n\nWorld\n') {
  const r = await app.inject({ method: 'POST', url: '/api/documents', payload: { markdown } });
  expect(r.statusCode).toBe(201);
  return json(r) as { id: string; rev: number; title: string; markdown: string };
}
async function upload(docId: string, data: Buffer, filename = 'shot.png', contentType = 'image/png') {
  const mp = multipart([{ filename, contentType, data }]);
  return app.inject({ method: 'POST', url: `/api/documents/${docId}/images`, payload: mp.payload, headers: mp.headers });
}

describe('errors and headers', () => {
  test('health', async () => {
    const r = await app.inject('/health');
    expect(json(r)).toEqual({ status: 'ok', worker: 'embedded', queue: 0 });
  });
  test('unknown ids → 404, malformed ids → 400, unknown api route → 404', async () => {
    expectError(await app.inject(`/api/documents/${UNKNOWN}`), 404, 'not_found');
    expectError(await app.inject(`/api/images/${UNKNOWN}`), 404, 'not_found');
    expectError(await app.inject(`/api/exports/${UNKNOWN}`), 404, 'not_found');
    expectError(await app.inject(`/api/versions/${UNKNOWN}`), 404, 'not_found');
    expectError(await app.inject('/api/documents/not-a-uuid'), 400, 'bad_request');
    expectError(await app.inject('/api/nope'), 404, 'not_found');
    expectError(await app.inject({ method: 'PUT', url: `/api/documents/${UNKNOWN}`, payload: { markdown: 'x', baseRev: 1 } }), 404);
  });
  test('invalid bodies → 400 with details', async () => {
    const d = await createDoc();
    const e = expectError(await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: 5 } }), 400, 'bad_request');
    expect(Array.isArray(e.details)).toBe(true);
    expectError(await app.inject({ method: 'POST', url: '/api/documents', payload: { markdown: 'x'.repeat(MAX_MARKDOWN_BYTES + 1) } }), 400);
    expectError(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/exports`, payload: { pageSize: 'A0' } }), 400);
    expectError(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/versions`, payload: { label: '   ' } }), 400);
    expectError(
      await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, headers: { 'content-type': 'application/json' }, payload: '{bad json' }),
      400,
    );
  });
  test('oversized JSON body → 413', async () => {
    const d = await createDoc();
    const r = await app.inject({
      method: 'PUT',
      url: `/api/documents/${d.id}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ markdown: '"'.repeat(MAX_MARKDOWN_BYTES * 2 + 100), baseRev: 1 }),
    });
    expectError(r, 413, 'too_large');
  });
  test('security headers', async () => {
    const r = await app.inject('/health');
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect((await app.inject('/api/nope')).headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('documents API', () => {
  test('create, list, get, save (CAS), delete, undelete', async () => {
    const d = await createDoc('# Title\n');
    expect(d).toMatchObject({ rev: 1, title: 'Title' });
    expect(json(await app.inject('/api/documents')).map((x: { id: string }) => x.id)).toEqual([d.id]);
    const s = await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: '# New\n', baseRev: 1 } });
    expect(json(s)).toMatchObject({ rev: 2, title: 'New' });
    const stale = expectError(
      await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: '# Stale\n', baseRev: 1 } }),
      409,
      'conflict',
    );
    expect(stale.details.current).toMatchObject({ rev: 2, markdown: '# New\n' });
    const forced = await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: '# Mine\n', baseRev: 1, force: true } });
    expect(json(forced)).toMatchObject({ rev: 3, markdown: '# Mine\n' });
    const versions = json(await app.inject(`/api/documents/${d.id}/versions`)) as { reason: string; id: string }[];
    const conflictV = versions.find((v) => v.reason === 'conflict');
    expect(conflictV).toBeDefined();
    expect(json(await app.inject(`/api/versions/${conflictV!.id}`)).markdown).toBe('# New\n');

    expect((await app.inject({ method: 'DELETE', url: `/api/documents/${d.id}` })).statusCode).toBe(204);
    expectError(await app.inject(`/api/documents/${d.id}`), 404);
    expect((await app.inject({ method: 'POST', url: `/api/documents/${d.id}/undelete` })).statusCode).toBe(200);
  });

  test('copy endpoint', async () => {
    const d = await createDoc('# Src\n');
    const r = await app.inject({ method: 'POST', url: `/api/documents/${d.id}/copy`, payload: {} });
    expect(r.statusCode).toBe(201);
    expect(json(r).id).not.toBe(d.id);
    expect(json(r).markdown).toBe('# Src\n');
    expectError(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/copy`, payload: { versionId: 'nope' } }), 400);
  });

  test('versions: create named, list ?named, label, restore', async () => {
    const d = await createDoc('# V1\n');
    const v = json(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/versions`, payload: { label: 'First' } }));
    await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: '# V2\n', baseRev: 1 } });
    const named = json(await app.inject(`/api/documents/${d.id}/versions?named=true`));
    expect(named.map((x: { label: string }) => x.label)).toEqual(['First']);
    const p = json(await app.inject({ method: 'PATCH', url: `/api/versions/${v.id}`, payload: { label: 'Renamed' } }));
    expect(p.label).toBe('Renamed');
    const r = json(await app.inject({ method: 'POST', url: `/api/versions/${v.id}/restore` }));
    expect(r.markdown).toBe('# V1\n');
    expect(r.rev).toBe(3);
  });

  test('import endpoint: zip bundle with images', async () => {
    const png = await noisePng(64, 48);
    const zip = makeZip([
      { name: 'bundle/doc.md', data: '# Imported\n\n![shot](./images/a.png)\n\n![gone](./images/gone.png)\n' },
      { name: 'bundle/images/a.png', data: png },
      { name: '../../escape.md', data: '# evil' },
    ]);
    const mp = multipart([{ filename: 'bundle.zip', contentType: 'application/zip', data: zip }]);
    const r = await app.inject({ method: 'POST', url: '/api/import', payload: mp.payload, headers: mp.headers });
    if (r.statusCode === 201) {
      const body = json(r);
      expect(body.documents).toHaveLength(1);
      expect(body.documents[0].title).toBe('Imported');
      expect(body.missing).toEqual(['./images/gone.png']);
      expect(body.documents[0].markdown).toMatch(/!\[shot\]\(\/api\/images\/[0-9a-f-]{36}\)/);
    } else {
      expectError(r, 400); // archive with a traversal entry refused as a whole is also acceptable
    }
    expectError(await app.inject({ method: 'POST', url: '/api/import', payload: { a: 1 } }), 400);
  });
});

describe('images API', () => {
  test('upload round trip, original, render (immutable with rev), w buckets', async () => {
    const d = await createDoc();
    const png = await noisePng(2000, 1000);
    const up = await upload(d.id, png);
    expect(up.statusCode).toBe(201);
    const img = json(up);
    expect(img).toMatchObject({ documentId: d.id, width: 2000, height: 1000, mime: 'image/png', rev: 1, hasAlpha: false });
    expect(img.url).toBe(`/api/images/${img.id}`);
    await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: { markdown: `# Doc\n\n![shot](${img.url})\n`, baseRev: 1 } });

    const orig = await app.inject(`/api/images/${img.id}/original`);
    expect(orig.rawPayload.equals(png)).toBe(true);
    expect(orig.headers['x-content-type-options']).toBe('nosniff');

    const r1 = await app.inject(`/api/images/${img.id}/render?rev=1`);
    expect(r1.statusCode).toBe(200);
    expect(r1.headers['content-type']).toBe('image/png');
    expect(r1.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(r1.rawPayload.equals(png)).toBe(true); // identity: served as-is
    expect((await app.inject(`/api/images/${img.id}/render`)).headers['cache-control']).toBe('no-cache');

    const r2 = await app.inject(`/api/images/${img.id}/render?rev=1&w=700`);
    expect((await sharp(r2.rawPayload).metadata()).width).toBe(960);
    expectError(await app.inject(`/api/images/${img.id}/render?rev=99`), 404);
    expectError(await app.inject(`/api/images/${img.id}/render?w=abc`), 400);

    // Save edits (crop) → render at new rev has crop dimensions.
    const edits: ImageEdits = { version: 2, crop: { x: 100, y: 50, w: 640, h: 360 }, annotations: [] };
    const s = await app.inject({ method: 'PUT', url: `/api/images/${img.id}/edits`, payload: { edits, baseRev: 1 } });
    expect(json(s).rev).toBe(2);
    const m = await sharp((await app.inject(`/api/images/${img.id}/render?rev=2`)).rawPayload).metadata();
    expect([m.width, m.height]).toEqual([640, 360]);
    // Old rev still renders the original (immutable URLs).
    expect((await app.inject(`/api/images/${img.id}/render?rev=1`)).rawPayload.equals(png)).toBe(true);

    expectError(await app.inject({ method: 'PUT', url: `/api/images/${img.id}/edits`, payload: { edits, baseRev: 1 } }), 409, 'conflict');
    expectError(
      await app.inject({ method: 'PUT', url: `/api/images/${img.id}/edits`, payload: { edits: { ...edits, version: 1 }, baseRev: 2 } }),
      400,
    );
    // Image edit records a version.
    expect(json(await app.inject(`/api/documents/${d.id}/versions`)).some((v: { reason: string }) => v.reason === 'image-edit')).toBe(true);
  });

  test('preview renders unsaved redactions, uncropped, no-store', async () => {
    const d = await createDoc();
    const img = json(await upload(d.id, await noisePng(300, 200)));
    const edits: ImageEdits = {
      version: 2,
      crop: { x: 0, y: 0, w: 100, h: 100 },
      annotations: [{ id: 'b', type: 'redact', x: 0, y: 0, w: 50, h: 50, mode: 'blackout', strength: 1 }],
    };
    const r = await app.inject({ method: 'POST', url: `/api/images/${img.id}/preview`, payload: { edits } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const { data, info } = await sharp(r.rawPayload).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([300, 200]);
    expect([data[0], data[1], data[2]]).toEqual([0x1c, 0x1a, 0x16]);
    // Saved state is unchanged.
    expect(json(await app.inject(`/api/images/${img.id}`)).rev).toBe(1);
    expectError(await app.inject({ method: 'POST', url: `/api/images/${img.id}/preview`, payload: { edits: { version: 2 } } }), 400);
  });

  test('upload rejections: text 415, svg 415, too large 413, not multipart 400, unknown doc 404', async () => {
    const d = await createDoc();
    expectError(await upload(d.id, Buffer.from('just text'), 'a.png', 'image/png'), 415, 'unsupported_media_type');
    expectError(await upload(d.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'a.svg', 'image/svg+xml'), 415);
    const big = Buffer.concat([await noisePng(10, 10), Buffer.alloc(MAX_IMAGE_BYTES + 10)]);
    expectError(await upload(d.id, big), 413, 'too_large');
    expectError(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/images`, payload: { x: 1 } }), 400);
    expectError(await upload(UNKNOWN, await noisePng(10, 10)), 404);
  });

  test('clone into another document', async () => {
    const a = await createDoc('# A');
    const b = await createDoc('# B');
    const img = json(await upload(a.id, await noisePng(20, 20)));
    const r = await app.inject({ method: 'POST', url: `/api/images/${img.id}/clone`, payload: { documentId: b.id } });
    expect(r.statusCode).toBe(201);
    expect(json(r)).toMatchObject({ documentId: b.id, width: 20 });
    expectError(await app.inject({ method: 'POST', url: `/api/images/${img.id}/clone`, payload: { documentId: UNKNOWN } }), 404);
  });
});

describe('exports API', () => {
  test('202 + poke, dedupe, 429 with Retry-After header', async () => {
    const docs = await Promise.all(['# 1', '# 2', '# 3', '# 4'].map((m) => createDoc(m)));
    const r1 = await app.inject({ method: 'POST', url: `/api/documents/${docs[0]!.id}/exports`, payload: { pageSize: 'A4' } });
    expect(r1.statusCode).toBe(202);
    expect(json(r1)).toMatchObject({ status: 'queued', pageSize: 'A4', documentTitle: '1', downloadUrl: null });
    expect(pokes).toBe(1);
    const dup = await app.inject({ method: 'POST', url: `/api/documents/${docs[0]!.id}/exports`, payload: {} });
    expect(json(dup).id).toBe(json(r1).id);
    await app.inject({ method: 'POST', url: `/api/documents/${docs[1]!.id}/exports`, payload: {} });
    await app.inject({ method: 'POST', url: `/api/documents/${docs[2]!.id}/exports`, payload: {} });
    const full = await app.inject({ method: 'POST', url: `/api/documents/${docs[3]!.id}/exports`, payload: {} });
    expectError(full, 429, 'queue_full');
    expect(Number(full.headers['retry-after'])).toBeGreaterThan(0);
    expectError(await app.inject({ method: 'POST', url: `/api/documents/${docs[3]!.id}/exports`, payload: { rev: 7 } }), 409);
    expect(json(await app.inject(`/api/documents/${docs[0]!.id}/exports`))).toHaveLength(1);
    expect(json(await app.inject('/health')).queue).toBe(3);
  });

  test('page range: normalised, part of the dedupe key, validated', async () => {
    const d = await createDoc('# R\n');
    const post = (payload: object) => app.inject({ method: 'POST', url: `/api/documents/${d.id}/exports`, payload });
    const whole = json(await post({}));
    expect(whole.pages).toBeNull();
    const a = json(await post({ pages: ' 1 - 2 , 4' }));
    expect(a.pages).toBe('1-2,4');
    expect(a.id).not.toBe(whole.id);
    expect(json(await post({ pages: '1-2,4' })).id).toBe(a.id);
    expect(json(await post({ pages: '' })).id).toBe(whole.id);
    for (const bad of ['0', '3-1', 'x', '1,,2']) expectError(await post({ pages: bad }), 400);
  });

  test('file download: 409 until ready, then PDF with sanitised Content-Disposition; retry endpoint', async () => {
    const d = await createDoc('# Q "quoted" / slashed\\ ünïcødé 📄\n');
    const job = json(await app.inject({ method: 'POST', url: `/api/documents/${d.id}/exports`, payload: {} }));
    expectError(await app.inject(`/api/exports/${job.id}/file`), 409);
    expectError(await app.inject({ method: 'POST', url: `/api/exports/${job.id}/retry` }), 409);
    const file = path.join(t.dir, 'fake.pdf');
    fs.writeFileSync(file, '%PDF-1.4 fake');
    const c = t.ctx.queue.claim('w')!;
    t.ctx.queue.succeed(c.id, 'w', { filePath: file, bytes: 13, pageCount: 1, warnings: [] });
    const r = await app.inject(`/api/exports/${job.id}/file`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.body).toBe('%PDF-1.4 fake');
    const cd = String(r.headers['content-disposition']);
    expect(cd).toMatch(/^attachment; filename="[\x20-\x7e]+\.pdf"; filename\*=UTF-8''[^\s"]+\.pdf$/);
    const ascii = /filename="([^"]*)"/.exec(cd)![1]!;
    expect(ascii).not.toMatch(/["\\/]/);
    expect(decodeURIComponent(/filename\*=UTF-8''(.*)$/.exec(cd)![1]!)).toContain('ünïcødé 📄');

    // Fail it and retry through the API.
    t.ctx.db.prepare("UPDATE export_jobs SET status='failed' WHERE id = ?").run(job.id);
    const before = pokes;
    const rr = await app.inject({ method: 'POST', url: `/api/exports/${job.id}/retry` });
    expect(rr.statusCode).toBe(202);
    expect(json(rr)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(pokes).toBe(before + 1);
  });

  test.each([
    ['plain', 'Report', 'Report'],
    ['quotes', 'Say "hi"', 'Say  hi'],
    ['slashes', 'a/b\\c:d*e?f<g>h|i', 'a b c d e f g h i'],
    ['control chars', 'line\r\nbreak\tTab', 'line break Tab'],
    ['unicode', 'Café ☕ 日本', 'Caf_ _ __'],
    ['empty', '', 'document'],
    ['only bad', '"""///', 'document'],
  ])('contentDisposition %s', (_n, title, ascii) => {
    const cd = contentDisposition(title);
    expect(cd).toContain(`filename="${ascii}.pdf"`);
    expect(cd).not.toMatch(/[\r\n]/);
    const star = /filename\*=UTF-8''(.*)$/.exec(cd)![1]!;
    expect(star).not.toMatch(/[\s"';]/);
  });

  test('very long titles are clipped', () => {
    const cd = contentDisposition('x'.repeat(1000));
    expect(cd.length).toBeLessThan(400);
  });
});

describe('SPA fallback', () => {
  test('serves index.html for app routes but never for /api', async () => {
    const dist = path.join(t.dir, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>trupperMD</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'app-abc.js'), 'console.log(1)');
    const t2 = makeCtx({ webDist: dist });
    const app2 = await buildApp(t2.ctx);
    try {
      const r = await app2.inject('/documents/123');
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.body).toContain('trupperMD');
      expect(r.headers['cache-control']).toBe('no-cache');
      const a = await app2.inject('/assets/app-abc.js');
      expect(a.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      const api = await app2.inject('/api/does-not-exist');
      expectError(api, 404, 'not_found');
      expect((await app2.inject({ method: 'POST', url: '/somewhere' })).statusCode).toBe(404);
      fs.writeFileSync(path.join(t.dir, 'secret.txt'), 'TOPSECRET');
      for (const u of ['/../secret.txt', '/assets/../../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/assets/%2e%2e/%2e%2e/secret.txt']) {
        expect((await app2.inject(u)).body).not.toContain('TOPSECRET');
      }
    } finally {
      await app2.close();
      t2.cleanup();
    }
  });
});
