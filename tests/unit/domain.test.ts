import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import sharp from 'sharp';
import { EMPTY_EDITS, MAX_IMAGE_BYTES, imageIdFromUrl, type ImageEdits } from '@truppermd/shared';
import { findImages } from '@truppermd/markdown';
import { AppError } from '../../apps/server/src/domain/errors.ts';
import { LEASE_MS, MAX_ATTEMPTS, snapshotHash } from '../../apps/server/src/domain/exports.ts';
import { readDirectory, readZip, safeBundlePath, ZIP_LIMITS } from '../../apps/server/src/domain/importer.ts';
import { ACTIVE_SNAPSHOT_MS, IDLE_SNAPSHOT_MS } from '../../apps/server/src/domain/versions.ts';
import { isoAgo, makeCtx, makeZip, noisePng, sampleDir, sampleImage, solidPng, type TestCtx } from '../helpers.ts';

let t: TestCtx;
beforeEach(() => {
  t = makeCtx();
});
afterEach(() => t.cleanup());

const status = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p);
    return 'ok';
  } catch (e) {
    return e instanceof AppError ? e.status : `non-AppError: ${String(e)}`;
  }
};
const redRect = (id = 'r1'): ImageEdits['annotations'][number] => ({
  id, type: 'rect', x: 10, y: 10, w: 20, h: 20, stroke: '#FF0000', strokeWidth: 4, fill: null,
});

describe('documents: optimistic concurrency', () => {
  test('rename keeps the markdown untouched, survives edits, and blank follows the heading again', () => {
    const d = t.ctx.docs.create('# Heading');
    const renamed = t.ctx.docs.rename(d.id, '  My   file \n name ');
    expect(renamed.title).toBe('My file name');
    expect(renamed.markdown).toBe('# Heading');
    expect(renamed.rev).toBe(d.rev);
    expect(renamed.updatedAt).toBe(d.updatedAt);
    expect(t.ctx.docs.save(d.id, '# Other heading', d.rev).title).toBe('My file name');
    expect(t.ctx.docs.list().find((x) => x.id === d.id)?.title).toBe('My file name');
    expect(t.ctx.docs.rename(d.id, '   ').title).toBe('Other heading');
    expect(t.ctx.docs.save(d.id, '# Third', d.rev + 1).title).toBe('Third');
  });

  test('save with current baseRev bumps rev; stale baseRev → 409 with current state', async () => {
    const d = t.ctx.docs.create('# One');
    expect(d.rev).toBe(1);
    const s1 = t.ctx.docs.save(d.id, '# Two', 1);
    expect(s1.rev).toBe(2);
    expect(s1.title).toBe('Two');
    try {
      t.ctx.docs.save(d.id, '# Stale', 1);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).status).toBe(409);
      expect(((e as AppError).details as { current: { rev: number; markdown: string } }).current).toMatchObject({ rev: 2, markdown: '# Two' });
    }
    expect(t.ctx.docs.get(d.id).markdown).toBe('# Two');
  });
  test('saving identical markdown does not bump rev', () => {
    const d = t.ctx.docs.create('# One');
    expect(t.ctx.docs.save(d.id, '# One', 1).rev).toBe(1);
  });
  test('force writes over a stale rev and calls onForce first', () => {
    const d = t.ctx.docs.create('# One');
    t.ctx.docs.save(d.id, '# Two', 1);
    let called = false;
    const s = t.ctx.docs.save(d.id, '# Mine', 1, true, () => {
      called = true;
      expect(t.ctx.docs.get(d.id).markdown).toBe('# Two');
    });
    expect(called).toBe(true);
    expect(s).toMatchObject({ rev: 3, markdown: '# Mine' });
  });
  test('soft delete hides from list and get; undelete restores', async () => {
    const d = t.ctx.docs.create('# One');
    t.ctx.docs.softDelete(d.id);
    expect(t.ctx.docs.list()).toHaveLength(0);
    expect(await status(() => t.ctx.docs.get(d.id))).toBe(404);
    expect(await status(() => t.ctx.docs.softDelete(d.id))).toBe(404);
    t.ctx.docs.restoreDeleted(d.id);
    expect(t.ctx.docs.get(d.id).title).toBe('One');
  });
});

describe('images: ingest validation', () => {
  test.each([
    ['plain text', Buffer.from('hello, I am not an image at all')],
    ['zip', makeZip([{ name: 'a.txt', data: 'x' }])],
    ['svg', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>')],
    ['pdf', Buffer.from('%PDF-1.4\n%âãÏÓ\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')],
  ])('rejects %s with 415', async (_n, buf) => {
    const d = t.ctx.docs.create('x');
    expect(await status(t.ctx.images.ingest(d.id, buf))).toBe(415);
  });
  test('rejects empty with 400 and oversize with 413', async () => {
    const d = t.ctx.docs.create('x');
    expect(await status(t.ctx.images.ingest(d.id, Buffer.alloc(0)))).toBe(400);
    const png = await solidPng(10, 10);
    const big = Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect(await status(t.ctx.images.ingest(d.id, big))).toBe(413);
  });
  test('rejects truncated and corrupt PNGs (415) instead of storing them', async () => {
    const d = t.ctx.docs.create('x');
    const png = await noisePng(400, 300);
    expect(await status(t.ctx.images.ingest(d.id, png.subarray(0, png.length >> 1)))).toBe(415);
    expect(await status(t.ctx.images.ingest(d.id, png.subarray(0, 64)))).toBe(415);
    const corrupt = Buffer.concat([png.subarray(0, 200), Buffer.alloc(png.length - 200, 7)]);
    expect(await status(t.ctx.images.ingest(d.id, corrupt))).toBe(415);
    const jpg = await sharp(png).jpeg().toBuffer();
    expect(await status(t.ctx.images.ingest(d.id, jpg.subarray(0, jpg.length >> 1)))).toBe(415);
  });
  test('decompression bomb (> 120 MP) is rejected', async () => {
    const d = t.ctx.docs.create('x');
    // 12000×12000 single-colour PNG compresses to a few hundred KB.
    const bomb = await sharp({ create: { width: 12_000, height: 12_000, channels: 3, background: '#ffffff' } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.byteLength).toBeLessThan(MAX_IMAGE_BYTES);
    expect(await status(t.ctx.images.ingest(d.id, bomb))).toBe(415);
  });
  test('EXIF-rotated JPEG is baked to the displayed orientation', async () => {
    const d = t.ctx.docs.create('x');
    const jpg = await sharp(await noisePng(100, 50)).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(jpg).metadata()).orientation).toBe(6);
    const img = await t.ctx.images.ingest(d.id, jpg);
    expect([img.width, img.height]).toEqual([50, 100]);
    expect(img.mime).toBe('image/jpeg');
    const stored = await t.ctx.blobs.get(t.ctx.images.record(img.id).blobSha);
    const m = await sharp(stored).metadata();
    expect([m.width, m.height]).toEqual([50, 100]);
    expect(m.orientation ?? 1).toBe(1);
  });
  test('alpha detection: transparent sample true, opaque PNG with alpha channel false', async () => {
    const d = t.ctx.docs.create('x');
    const a = await t.ctx.images.ingest(d.id, sampleImage('03-checkout-visual-audit', 'payment-state-diagram.png'));
    expect(a.hasAlpha).toBe(true);
    const opaqueRgba = await solidPng(20, 20, { r: 1, g: 2, b: 3, alpha: 1 });
    expect((await sharp(opaqueRgba).metadata()).hasAlpha).toBe(true);
    expect((await t.ctx.images.ingest(d.id, opaqueRgba)).hasAlpha).toBe(false);
    expect((await t.ctx.images.ingest(d.id, await solidPng(20, 20, { r: 1, g: 2, b: 3, alpha: 0.5 }))).hasAlpha).toBe(true);
  });
  test('same bytes twice → two images, one blob', async () => {
    const d = t.ctx.docs.create('x');
    const png = await noisePng(30, 30);
    const a = await t.ctx.images.ingest(d.id, png);
    const b = await t.ctx.images.ingest(d.id, png);
    expect(a.id).not.toBe(b.id);
    expect(t.ctx.images.record(a.id).blobSha).toBe(t.ctx.images.record(b.id).blobSha);
  });
});

describe('images: saveEdits', () => {
  test('CAS, crop normalisation and immutable revisions', async () => {
    const d = t.ctx.docs.create('x');
    const img = await t.ctx.images.ingest(d.id, await noisePng(200, 100));
    expect(img.rev).toBe(1);
    expect(img.edits).toEqual(EMPTY_EDITS);
    const e1 = { version: 2 as const, crop: { x: 150.6, y: -0, w: 999, h: 50 }, annotations: [redRect()] };
    const s1 = t.ctx.images.saveEdits(img.id, e1, 1);
    expect(s1.rev).toBe(2);
    expect(s1.edits.crop).toEqual({ x: 151, y: 0, w: 49, h: 50 });
    expect(await status(() => t.ctx.images.saveEdits(img.id, { ...e1, annotations: [] }, 1))).toBe(409);
    const forced = t.ctx.images.saveEdits(img.id, { ...e1, crop: { x: 0, y: 0, w: 200, h: 100 }, annotations: [] }, 1, true);
    expect(forced.rev).toBe(3);
    expect(forced.edits.crop).toBeNull();
    // Old revisions stay readable.
    expect(t.ctx.images.edits(img.id, 2).annotations).toHaveLength(1);
    expect(t.ctx.images.edits(img.id, 1)).toEqual(EMPTY_EDITS);
  });
  test('invalid edits throw before writing', async () => {
    const d = t.ctx.docs.create('x');
    const img = await t.ctx.images.ingest(d.id, await noisePng(20, 20));
    expect(() => t.ctx.images.saveEdits(img.id, { version: 2, crop: null, annotations: [{ ...redRect(), x: Number.NaN }] } as ImageEdits, 1)).toThrow();
    expect(t.ctx.images.get(img.id).rev).toBe(1);
  });
});

async function importSample(name: string) {
  const res = await t.ctx.importer.importBundle(await readDirectory(sampleDir(name)));
  return res;
}

describe('versions', () => {
  test('snapshot dedupe: identical content is skipped unless named', () => {
    const d = t.ctx.docs.create('# A');
    expect(t.ctx.versions.snapshot(d.id, 'auto')).not.toBeNull();
    expect(t.ctx.versions.snapshot(d.id, 'auto')).toBeNull();
    expect(t.ctx.versions.snapshot(d.id, 'image-edit')).toBeNull();
    expect(t.ctx.versions.snapshot(d.id, 'manual', { label: 'Named' })).not.toBeNull();
    t.ctx.docs.save(d.id, '# B', 1);
    expect(t.ctx.versions.snapshot(d.id, 'auto')).not.toBeNull();
    expect(t.ctx.versions.list(d.id).map((v) => v.reason)).toEqual(['auto', 'manual', 'auto']);
  });

  test('maybeAutoSnapshot: idle (2 min) and active (10 min) cadence', () => {
    const d = t.ctx.docs.create('# A');
    expect(t.ctx.versions.maybeAutoSnapshot(d.id)).toBeNull(); // never edited
    t.ctx.versions.snapshot(d.id, 'import');
    t.ctx.db.prepare('UPDATE document_versions SET created_at = ?').run(isoAgo(60_000));
    t.ctx.docs.save(d.id, '# B', 1);
    const now = Date.now();
    expect(t.ctx.versions.maybeAutoSnapshot(d.id, now + 30_000)).toBeNull();
    expect(t.ctx.versions.maybeAutoSnapshot(d.id, now + IDLE_SNAPSHOT_MS - 5_000)).toBeNull();
    const idle = t.ctx.versions.maybeAutoSnapshot(d.id, now + IDLE_SNAPSHOT_MS + 1_000);
    expect(idle?.reason).toBe('auto');
    // Nothing new since → no snapshot even much later.
    expect(t.ctx.versions.maybeAutoSnapshot(d.id, now + 3 * ACTIVE_SNAPSHOT_MS)).toBeNull();

    // Active: continuous edits, last version 11 min old, last edit just now.
    t.ctx.db.prepare('UPDATE document_versions SET created_at = ?').run(isoAgo(ACTIVE_SNAPSHOT_MS + 60_000));
    t.ctx.docs.save(d.id, '# C', 2);
    expect(t.ctx.versions.maybeAutoSnapshot(d.id, Date.now())?.reason).toBe('auto');
    // A fresh version → active window closed again.
    t.ctx.db.prepare('UPDATE document_versions SET created_at = ? WHERE markdown = ?').run(isoAgo(5 * 60_000), '# C');
    t.ctx.docs.save(d.id, '# D', 3);
    expect(t.ctx.versions.maybeAutoSnapshot(d.id, Date.now())).toBeNull();
    expect(t.ctx.versions.sweep(Date.now() + IDLE_SNAPSHOT_MS + 1000)).toBe(1);
  });

  test('thinning keeps the last 24h, one per hour for 7 days, and every named/safety version', () => {
    const d = t.ctx.docs.create('# A');
    const ins = t.ctx.db.prepare(
      `INSERT INTO document_versions (id, document_id, doc_rev, title, markdown, image_revs_json, content_hash, reason, label, created_at)
       VALUES (?, ?, 1, 'A', ?, '{}', ?, ?, ?, ?)`,
    );
    const hourStart = Math.floor((Date.now() - 2 * 86_400_000) / 3_600_000) * 3_600_000;
    const mk = (n: string, at: number, reason = 'auto', label: string | null = null) =>
      ins.run(n, d.id, n, n, reason, label, new Date(at).toISOString());
    // 4 autos in the same hour two days ago, plus a named one and a restore in that hour.
    mk('old1', hourStart + 1_000);
    mk('old2', hourStart + 2_000);
    mk('old3', hourStart + 3_000, 'image-edit');
    mk('old4', hourStart + 4_000);
    mk('named', hourStart + 5_000, 'auto', 'Keep me');
    mk('restore', hourStart + 6_000, 'restore');
    // Recent: all kept.
    mk('recent1', Date.now() - 60_000);
    mk('recent2', Date.now() - 50_000);
    // Ten days ago, same day: one kept.
    const dayStart = Math.floor((Date.now() - 10 * 86_400_000) / 86_400_000) * 86_400_000;
    mk('d1', dayStart + 1_000);
    mk('d2', dayStart + 3_700_000);
    t.ctx.versions.thin(d.id);
    const left = new Set((t.ctx.db.prepare('SELECT markdown FROM document_versions').all() as { markdown: string }[]).map((r) => r.markdown));
    expect(left.has('named')).toBe(true);
    expect(left.has('restore')).toBe(true);
    expect(left.has('recent1') && left.has('recent2')).toBe(true);
    expect(['old1', 'old2', 'old3', 'old4'].filter((x) => left.has(x))).toHaveLength(1);
    expect(['d1', 'd2'].filter((x) => left.has(x))).toHaveLength(1);
  });

  test('restore re-applies old image edits and records pre-restore + restore; restore is undoable', async () => {
    const { documents } = await importSample('01-sso-onboarding-guide');
    const doc = documents[0]!;
    const imgId = imageIdFromUrl(findImages(doc.markdown)[0]!.url)!;
    const v1 = t.ctx.versions.snapshot(doc.id, 'manual', { label: 'Clean' })!;
    const img = t.ctx.images.get(imgId);
    const edits: ImageEdits = { version: 2, crop: { x: 0, y: 0, w: 400, h: 300 }, annotations: [redRect()] };
    t.ctx.images.saveEdits(imgId, edits, img.rev);
    t.ctx.versions.snapshot(doc.id, 'image-edit');
    t.ctx.docs.save(doc.id, doc.markdown + '\nNew paragraph.\n', doc.rev);

    const restored = t.ctx.versions.restore(doc.id, v1.id);
    expect(restored.markdown).toBe(doc.markdown);
    expect(t.ctx.images.get(imgId).edits).toEqual(EMPTY_EDITS);
    const list = t.ctx.versions.list(doc.id);
    expect(list[0]!.reason).toBe('restore');
    expect(list[1]!.reason).toBe('pre-restore');

    // Undo the restore by restoring the pre-restore snapshot.
    const undo = t.ctx.versions.restore(doc.id, list[1]!.id);
    expect(undo.markdown).toContain('New paragraph.');
    expect(t.ctx.images.get(imgId).edits).toEqual(edits);
    expect(t.ctx.versions.get(doc.id, list[1]!.id).images[imgId]!.edits).toEqual(edits);
  });

  test('versions from another document are 404', async () => {
    const a = t.ctx.docs.create('# A');
    const b = t.ctx.docs.create('# B');
    const v = t.ctx.versions.snapshot(a.id, 'manual', { label: 'x' })!;
    expect(await status(() => t.ctx.versions.get(b.id, v.id))).toBe(404);
    expect(await status(() => t.ctx.versions.restore(b.id, v.id))).toBe(404);
  });

  test('copy clones images (same blob, new ids, same edits) and rewrites URLs', async () => {
    const { documents } = await importSample('03-checkout-visual-audit');
    const doc = documents[0]!;
    const ids = findImages(doc.markdown).map((r) => imageIdFromUrl(r.url)!);
    expect(ids).toHaveLength(3);
    const e: ImageEdits = { version: 2, crop: null, annotations: [redRect('x')] };
    t.ctx.images.saveEdits(ids[0]!, e, 1);
    const v = t.ctx.versions.snapshot(doc.id, 'manual', { label: 'edited' })!;
    t.ctx.images.saveEdits(ids[0]!, EMPTY_EDITS, 2);

    const copy = t.ctx.versions.copy(doc.id);
    const copyIds = findImages(copy.markdown).map((r) => imageIdFromUrl(r.url)!);
    expect(copyIds).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(copyIds[i]).not.toBe(ids[i]);
      const src = t.ctx.images.record(ids[i]!);
      const dst = t.ctx.images.record(copyIds[i]!);
      expect(dst.blobSha).toBe(src.blobSha);
      expect(dst.documentId).toBe(copy.id);
    }
    expect(t.ctx.images.get(copyIds[0]!).edits).toEqual(EMPTY_EDITS);
    // Editing the copy never touches the original.
    t.ctx.images.saveEdits(copyIds[1]!, e, 1);
    expect(t.ctx.images.get(ids[1]!).edits).toEqual(EMPTY_EDITS);

    const fromVersion = t.ctx.versions.copy(doc.id, v.id);
    const vIds = findImages(fromVersion.markdown).map((r) => imageIdFromUrl(r.url)!);
    expect(t.ctx.images.get(vIds[0]!).edits).toEqual(e);
    expect(copy.markdown.replace(/[0-9a-f-]{36}/g, 'ID')).toBe(doc.markdown.replace(/[0-9a-f-]{36}/g, 'ID'));
  });
});

describe('importer', () => {
  test('safeBundlePath rejects traversal and absolute paths', () => {
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/passwd', 'C:\\win\\x.md', 'c:/x', '..', '.', '', 'a\0b', '..\\..\\x']) {
      expect(safeBundlePath(bad)).toBeNull();
    }
    expect(safeBundlePath('a/./b/../c.md')).toBe('a/c.md');
    expect(safeBundlePath('dir\\img.png')).toBe('dir/img.png');
  });

  test('zip: traversal, absolute, __MACOSX and dotfiles never land in the bundle', async () => {
    const zip = makeZip([
      { name: 'doc/readme.md', data: '# Hi' },
      { name: '__MACOSX/doc/._readme.md', data: 'junk' },
      { name: 'doc/.hidden.md', data: 'junk' },
    ]);
    const b = await readZip(zip);
    expect([...b.keys()]).toEqual(['doc/readme.md']);
    for (const evil of ['../evil.md', '/abs/evil.md', 'a/../../evil.md']) {
      const z = makeZip([{ name: 'ok.md', data: '# ok' }, { name: evil, data: 'pwned' }]);
      // yauzl may refuse the archive outright, or we skip the entry — both are safe; it must never be kept.
      const res = await readZip(z).then(
        (m) => [...m.keys()],
        (e: unknown) => (e instanceof AppError ? e.status : String(e)),
      );
      if (Array.isArray(res)) {
        expect(res.every((k) => !k.includes('..') && !k.startsWith('/'))).toBe(true);
      } else expect(res).toBe(400);
    }
  });

  test('zip limits: too many entries, too large file, not a zip', async () => {
    const many = makeZip(Array.from({ length: ZIP_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
    expect(await status(readZip(many))).toBe(400);
    const saved = { ...ZIP_LIMITS };
    try {
      ZIP_LIMITS.maxFileBytes = 1000;
      expect(await status(readZip(makeZip([{ name: 'big.md', data: Buffer.alloc(2000, 65) }])))).toBe(400);
      ZIP_LIMITS.maxFileBytes = saved.maxFileBytes;
      ZIP_LIMITS.maxTotalBytes = 1500;
      expect(
        await status(readZip(makeZip([{ name: 'a.md', data: Buffer.alloc(900, 65) }, { name: 'b.md', data: Buffer.alloc(900, 65) }]))),
      ).toBe(400);
    } finally {
      Object.assign(ZIP_LIMITS, saved);
    }
    expect(await status(readZip(Buffer.from('definitely not a zip')))).toBe(400);
  });

  test('missing images reported; remote and traversal URLs untouched; CRLF normalised', async () => {
    const png = await noisePng(40, 30);
    const md = [
      '# Import test',
      '',
      '![ok](./images/ok.png)',
      '',
      '![missing](./images/missing.png)',
      '',
      '![remote](https://example.com/remote.png)',
      '',
      '![proto](//cdn.example.com/x.png)',
      '',
      '![escape](../../../etc/passwd)',
      '',
      '![data](data:image/png;base64,AAAA)',
      '',
      '![spaced](images/sp%20ace.png)',
      '',
    ].join('\r\n');
    const bundle = new Map<string, Buffer>([
      ['pkg/doc.md', Buffer.from('\uFEFF' + md)],
      ['pkg/images/ok.png', png],
      ['pkg/images/sp ace.png', png],
      ['etc/passwd', Buffer.from('root:x')],
    ]);
    const { documents, missing } = await t.ctx.importer.importBundle(bundle);
    expect(documents).toHaveLength(1);
    const out = documents[0]!.markdown;
    expect(out).not.toContain('\r');
    expect(out.startsWith('# Import test')).toBe(true);
    expect(missing.sort()).toEqual(['../../../etc/passwd', './images/missing.png'].sort());
    expect(out).toContain('https://example.com/remote.png');
    expect(out).toContain('//cdn.example.com/x.png');
    expect(out).toContain('data:image/png;base64,AAAA');
    expect(out).toContain('](../../../etc/passwd)');
    const hosted = findImages(out).filter((r) => imageIdFromUrl(r.url));
    expect(hosted.map((r) => r.alt)).toEqual(['ok', 'spaced']);
    // Bytes other than the rewritten URLs are preserved.
    expect(out.replace(/\/api\/images\/[0-9a-f-]{36}/g, 'URL')).toBe(
      md.replace(/\r\n/g, '\n').replace('./images/ok.png', 'URL').replace('images/sp%20ace.png', 'URL'),
    );
    expect(t.ctx.versions.list(documents[0]!.id).map((v) => v.reason)).toEqual(['import']);
  });

  test('every sample imports with all images resolved', async () => {
    for (const name of ['01-sso-onboarding-guide', '02-webhook-delivery-runbook', '03-checkout-visual-audit']) {
      const { documents, missing } = await importSample(name);
      expect(missing).toEqual([]);
      const refs = findImages(documents[0]!.markdown);
      expect(refs.length).toBeGreaterThan(0);
      expect(refs.every((r) => imageIdFromUrl(r.url))).toBe(true);
    }
  });

  test('no markdown → 400', async () => {
    expect(await status(t.ctx.importer.importBundle(new Map([['a.png', Buffer.from('x')]])))).toBe(400);
  });
});

describe('export queue', () => {
  test('dedupe by snapshot hash; new content → new job; stale rev → 409', async () => {
    const d = t.ctx.docs.create('# A');
    const j1 = t.ctx.exports.request(d.id, 'A4');
    const j2 = t.ctx.exports.request(d.id, 'A4');
    expect(j2.id).toBe(j1.id);
    expect(t.ctx.exports.request(d.id, 'Letter').id).not.toBe(j1.id);
    t.ctx.docs.save(d.id, '# B', 1);
    expect(t.ctx.exports.request(d.id, 'A4').id).not.toBe(j1.id);
    expect(await status(() => t.ctx.exports.request(d.id, 'A4', 1))).toBe(409);
    expect(snapshotHash(t.ctx.exports.buildSnapshot(d.id, 'A4'))).toBe(snapshotHash(t.ctx.exports.buildSnapshot(d.id, 'A4')));
  });

  test('queue full → 429 with Retry-After', () => {
    t.cleanup();
    t = makeCtx({ maxQueuedExports: 2 });
    const ids = ['# 1', '# 2', '# 3'].map((m) => t.ctx.docs.create(m).id);
    t.ctx.exports.request(ids[0]!, 'A4');
    t.ctx.exports.request(ids[1]!, 'A4');
    try {
      t.ctx.exports.request(ids[2]!, 'A4');
      expect.unreachable();
    } catch (e) {
      expect((e as AppError).status).toBe(429);
      expect((e as AppError).headers?.['Retry-After']).toBeDefined();
    }
    // A duplicate of an already queued job is still served.
    expect(t.ctx.exports.request(ids[0]!, 'A4').status).toBe('queued');
  });

  test('claim → lease expiry reclaim → heartbeat ownership', () => {
    const d = t.ctx.docs.create('# A');
    const j = t.ctx.exports.request(d.id, 'A4');
    const now = Date.now();
    const c1 = t.ctx.queue.claim('w1', now)!;
    expect(c1).toMatchObject({ id: j.id, attempts: 1 });
    expect(t.ctx.queue.claim('w2', now + 1000)).toBeNull();
    expect(t.ctx.queue.heartbeat(j.id, 'w1', now + 1000)).toBe(true);
    // Heartbeat extended the lease: not reclaimable at the original expiry.
    expect(t.ctx.queue.claim('w2', now + LEASE_MS + 10)).toBeNull();
    const c2 = t.ctx.queue.claim('w2', now + 1000 + LEASE_MS + 10)!;
    expect(c2).toMatchObject({ id: j.id, attempts: 2 });
    expect(t.ctx.queue.heartbeat(j.id, 'w1')).toBe(false);
    expect(t.ctx.queue.heartbeat(j.id, 'w2')).toBe(true);
    // A late success from the old worker is ignored.
    t.ctx.queue.succeed(j.id, 'w1', { filePath: '/tmp/x.pdf', bytes: 1, pageCount: 1, warnings: [] });
    expect(t.ctx.exports.get(j.id).status).toBe('running');
    t.ctx.queue.succeed(j.id, 'w2', { filePath: '/tmp/x.pdf', bytes: 10, pageCount: 2, warnings: [] });
    expect(t.ctx.exports.get(j.id)).toMatchObject({ status: 'succeeded', pageCount: 2, downloadUrl: `/api/exports/${j.id}/file` });
  });

  test('lease expiry after the final attempt fails the job', () => {
    const d = t.ctx.docs.create('# A');
    const j = t.ctx.exports.request(d.id, 'A4');
    let now = Date.now();
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      expect(t.ctx.queue.claim(`w${i}`, now)?.attempts).toBe(i);
      now += LEASE_MS + 1;
    }
    expect(t.ctx.queue.claim('wX', now)).toBeNull();
    expect(t.ctx.exports.get(j.id)).toMatchObject({ status: 'failed', error: 'Export worker stopped responding' });
  });

  test('fail → exponential backoff → failed after 3 attempts → retry', async () => {
    const d = t.ctx.docs.create('# A');
    const j = t.ctx.exports.request(d.id, 'A4');
    const now = Date.now();
    const c1 = t.ctx.queue.claim('w', now)!;
    t.ctx.queue.fail(j.id, 'w', 'boom 1', c1.attempts, now);
    expect(t.ctx.exports.get(j.id)).toMatchObject({ status: 'queued', error: 'boom 1' });
    expect(t.ctx.queue.claim('w', now + 999)).toBeNull();
    const c2 = t.ctx.queue.claim('w', now + 1000)!;
    expect(c2.attempts).toBe(2);
    t.ctx.queue.fail(j.id, 'w', 'boom 2', c2.attempts, now + 1000);
    expect(t.ctx.queue.claim('w', now + 2999)).toBeNull();
    const c3 = t.ctx.queue.claim('w', now + 3000)!;
    expect(c3.attempts).toBe(3);
    t.ctx.queue.fail(j.id, 'w', 'x'.repeat(2000), c3.attempts, now + 3000);
    const failed = t.ctx.exports.get(j.id);
    expect(failed.status).toBe('failed');
    expect(failed.error!.length).toBeLessThanOrEqual(500);
    expect(t.ctx.queue.claim('w', now + 1e9)).toBeNull();
    // A failed snapshot is not reused by dedupe: a new request makes a new job.
    expect(t.ctx.exports.request(d.id, 'A4').id).not.toBe(j.id);

    const retried = t.ctx.exports.retry(j.id);
    expect(retried).toMatchObject({ status: 'queued', attempts: 0, error: null });
    expect(await status(() => t.ctx.exports.retry(j.id))).toBe(409);
    expect(await status(() => t.ctx.exports.filePath(j.id))).toBe(409);
  });

  test('queuePosition and activeCount', () => {
    const ids = ['# 1', '# 2', '# 3'].map((m) => t.ctx.docs.create(m).id);
    const jobs = ids.map((id) => t.ctx.exports.request(id, 'A4'));
    expect(t.ctx.exports.activeCount()).toBe(3);
    expect(jobs[0]!.queuePosition).toBe(0);
    expect(jobs.map((j) => t.ctx.exports.get(j.id).queuePosition)).toEqual([0, 1, 2]);
    expect(t.ctx.queue.claim("w")!.id).toBe(jobs[0]!.id);
    expect(t.ctx.exports.get(jobs[2]!.id).queuePosition).toBe(1);
  });
});
