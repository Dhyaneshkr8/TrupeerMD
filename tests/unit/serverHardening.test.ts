import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { PermanentError } from '../../apps/server/src/domain/errors.ts';
import { fileSlug } from '../../apps/server/src/domain/bundle.ts';
import { AppError } from '../../apps/server/src/domain/errors.ts';
import { LEASE_MS } from '../../apps/server/src/domain/exports.ts';
import { newZipBudget, readZip, ZIP_LIMITS } from '../../apps/server/src/domain/importer.ts';
import { cssString } from '../../apps/server/src/render/printCss.ts';
import { contentDisposition } from '../../apps/server/src/routes/exports.ts';
import { mapLimit, Semaphore } from '../../apps/server/src/util/concurrency.ts';
import { makeCtx, makeZip, solidPng, type TestCtx } from '../helpers.ts';

let t: TestCtx;
beforeEach(() => {
  t = makeCtx();
});
afterEach(() => t.cleanup());

const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return e instanceof AppError ? e.status : `non-AppError: ${String(e)}`;
  }
};

describe('concurrency helpers', () => {
  test('mapLimit keeps order and never exceeds the limit', async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, n * 3));
      live--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0]);
    expect(peak).toBe(2);
    expect(await mapLimit([], 3, async (x) => x)).toEqual([]);
  });

  test('Semaphore bounds parallelism and releases on errors', async () => {
    const sem = new Semaphore(2);
    let live = 0;
    let peak = 0;
    const job = (fail: boolean) =>
      sem.run(async () => {
        live++;
        peak = Math.max(peak, live);
        await new Promise((r) => setTimeout(r, 5));
        live--;
        if (fail) throw new Error('boom');
      });
    const results = await Promise.allSettled([job(false), job(true), job(false), job(true), job(false)]);
    expect(peak).toBe(2);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'rejected', 'fulfilled']);
    await job(false); // still usable: no leaked permit
  });
});

describe('export queue: ownership, permanent failures, files', () => {
  const claimOne = () => {
    const d = t.ctx.docs.create('# A');
    const j = t.ctx.exports.request(d.id, 'A4');
    const now = Date.now();
    return { d, j, now, c: t.ctx.queue.claim('w1', now)! };
  };

  test('a worker that lost its lease cannot record success or failure', () => {
    const { j, now } = claimOne();
    t.ctx.queue.claim('w2', now + LEASE_MS + 10); // w1's lease expired: w2 owns it
    expect(t.ctx.queue.succeed(j.id, 'w1', { filePath: '/x', bytes: 1, pageCount: 1, warnings: [] })).toBe(false);
    expect(t.ctx.queue.fail(j.id, 'w1', 'late', 1)).toBe(false);
    expect(t.ctx.exports.get(j.id).status).toBe('running');
    expect(t.ctx.queue.succeed(j.id, 'w2', { filePath: '/x', bytes: 1, pageCount: 1, warnings: [] })).toBe(true);
    // Completed jobs are not rewritten by a second report from the same owner.
    expect(t.ctx.queue.succeed(j.id, 'w2', { filePath: '/y', bytes: 2, pageCount: 2, warnings: [] })).toBe(false);
  });

  test('a permanent failure skips the retries', () => {
    const { j, c } = claimOne();
    expect(c.attempts).toBe(1);
    expect(t.ctx.queue.fail(j.id, 'w1', 'Page range is outside this document', c.attempts, Date.now(), true)).toBe(true);
    expect(t.ctx.exports.get(j.id)).toMatchObject({ status: 'failed', error: 'Page range is outside this document' });
    expect(new PermanentError('x')).toBeInstanceOf(Error);
  });

  test('a finished export is only reused while its PDF still exists; downloads of expired files are 410', () => {
    const { d, j, now } = claimOne();
    const pdf = path.join(t.dir, 'out.pdf');
    fs.writeFileSync(pdf, '%PDF');
    t.ctx.queue.succeed(j.id, 'w1', { filePath: pdf, bytes: 4, pageCount: 1, warnings: [] });
    expect(t.ctx.exports.request(d.id, 'A4').id).toBe(j.id); // file present: deduped
    expect(t.ctx.exports.filePath(j.id).path).toBe(pdf);
    fs.rmSync(pdf);
    expect(code(() => t.ctx.exports.filePath(j.id))).toBe(410);
    const again = t.ctx.exports.request(d.id, 'A4');
    expect(again.id).not.toBe(j.id); // file gone: a fresh job instead of a dead download link
    expect(again.status).toBe('queued');
    expect(now).toBeGreaterThan(0);
  });

  test('expire keeps a PDF that a newer job of the same snapshot still points at', () => {
    const d = t.ctx.docs.create('# A');
    const shared = path.join(t.dir, 'shared.pdf');
    fs.writeFileSync(shared, '%PDF');
    const old = t.ctx.exports.request(d.id, 'A4');
    t.ctx.queue.claim('w', Date.now());
    t.ctx.queue.succeed(old.id, 'w', { filePath: shared, bytes: 4, pageCount: 1, warnings: [] });
    // A second job of the same snapshot (e.g. after the file was missing) pointing at the same path.
    t.ctx.db.prepare("UPDATE export_jobs SET created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(old.id);
    t.ctx.db
      .prepare(
        `INSERT INTO export_jobs (id, document_id, doc_rev, snapshot_json, snapshot_hash, page_size, status, created_at, renderer_version, file_path)
         SELECT 'newer', document_id, doc_rev, snapshot_json, snapshot_hash, page_size, 'succeeded', ?, renderer_version, file_path FROM export_jobs WHERE id = ?`,
      )
      .run(new Date().toISOString(), old.id);
    const doomed = t.ctx.queue.expire('2010-01-01T00:00:00.000Z');
    expect(doomed).toEqual([]); // old row deleted, file kept for 'newer'
    expect(t.ctx.queue.expire('2999-01-01T00:00:00.000Z')).toEqual([shared]); // nobody references it now
  });

  test('retry honours the queue cap', () => {
    const small = makeCtx({ maxQueuedExports: 1 });
    try {
      const a = small.ctx.docs.create('# A');
      const b = small.ctx.docs.create('# B');
      const ja = small.ctx.exports.request(a.id, 'A4');
      small.ctx.queue.claim('w', Date.now());
      small.ctx.queue.fail(ja.id, 'w', 'x', 3, Date.now(), true);
      small.ctx.exports.request(b.id, 'A4'); // fills the single queue slot
      expect(code(() => small.ctx.exports.retry(ja.id))).toBe(429);
    } finally {
      small.cleanup();
    }
  });
});

describe('download names and print CSS', () => {
  test('astral characters are never split, and the header is valid', () => {
    const title = 'a'.repeat(119) + '😀 tail';
    const h = contentDisposition(title);
    expect(h).toContain("filename*=UTF-8''");
    expect(h).toContain('%F0%9F%98%80'); // the emoji survived whole
    expect(contentDisposition("it's (a) test")).toContain('it%27s%20%28a%29%20test');
    expect(() => contentDisposition('lone \ud83d surrogate')).not.toThrow();
    const slug = fileSlug('😀'.repeat(100));
    expect(Array.from(slug)).toHaveLength(80);
    expect(slug.isWellFormed?.() ?? true).toBe(true);
  });

  test('cssString cannot close the surrounding <style>', () => {
    const css = cssString('</style><script>alert(1)</script>');
    expect(css).not.toContain('<');
    expect(css).toBe('"\\3c /style>\\3c script>alert(1)\\3c /script>"');
    expect(cssString('say "hi"\\\n')).toBe('"say \\"hi\\"\\\\ "');
  });
});

describe('import limits', () => {
  test('the decompressed-bytes budget is shared across archives of one request', async () => {
    const saved = { ...ZIP_LIMITS };
    try {
      ZIP_LIMITS.maxTotalBytes = 1500;
      const budget = newZipBudget();
      const zip = makeZip([{ name: 'a.md', data: Buffer.alloc(900, 65) }]);
      expect((await readZip(zip, budget)).size).toBe(1);
      let status = 0;
      try {
        await readZip(zip, budget); // each zip alone is fine, together they exceed the allowance
      } catch (e) {
        status = (e as AppError).status;
      }
      expect(status).toBe(400);
    } finally {
      Object.assign(ZIP_LIMITS, saved);
    }
  });
});

describe('search', () => {
  test('image links are skipped and a 1-character query stays bounded', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    t.ctx.docs.create(`# Notes\n\n![shot](/api/images/${id})\n\nthe 1 visible mention of one\n`);
    const r = t.ctx.search.search('1');
    expect(r.results[0]!.count).toBe(1); // only the prose "1"; the many 1s inside the image id are skipped
    const big = t.ctx.docs.create('a'.repeat(200_000));
    const res = t.ctx.search.search('a').results.find((x) => x.documentId === big.id)!;
    expect(res.count).toBeLessThanOrEqual(1000);
    expect(res.snippets).toHaveLength(3);
  });
});

describe('versions', () => {
  test('a null description clears it, undefined keeps it', () => {
    const d = t.ctx.docs.create('# A');
    const v = t.ctx.versions.snapshot(d.id, 'manual', { label: 'L', description: 'why' })!;
    expect(t.ctx.versions.label(d.id, v.id, 'L2').description).toBe('why');
    expect(t.ctx.versions.label(d.id, v.id, 'L3', null).description).toBeNull();
  });

  test('sweep only touches documents edited after their newest version', () => {
    const quiet = t.ctx.docs.create('# Quiet');
    t.ctx.versions.snapshot(quiet.id, 'manual', { label: 'now' });
    const busy = t.ctx.docs.create('# Busy');
    const saved = t.ctx.docs.save(busy.id, '# Busy\n\nchanged', busy.rev);
    expect(saved.rev).toBeGreaterThan(busy.rev);
    const before = t.ctx.versions.list(busy.id).length;
    expect(t.ctx.versions.sweep(Date.now() + 10 * 60_000)).toBeGreaterThanOrEqual(1);
    expect(t.ctx.versions.list(busy.id).length).toBe(before + 1);
    expect(t.ctx.versions.list(quiet.id)).toHaveLength(1);
    expect(t.ctx.versions.sweep(Date.now() + 20 * 60_000)).toBe(0); // idempotent
  });
});

describe('rasters', () => {
  test('previews of unsaved edits stay in memory and never reach the disk cache', async () => {
    const img = await t.ctx.images.ingest(t.ctx.docs.create('# A').id, await solidPng(300, 200));
    const rec = t.ctx.images.record(img.id);
    const edits = {
      version: 2 as const,
      crop: null,
      annotations: [{ id: 'r1', type: 'redact' as const, mode: 'blackout' as const, strength: 2, x: 10, y: 10, w: 50, h: 50 }],
    };
    const a = await t.ctx.rasters.preview(rec, edits as never);
    const b = await t.ctx.rasters.preview(rec, edits as never);
    expect(b).toBe(a); // second hit is the cached object
    expect(fs.readdirSync(t.ctx.paths.rasters)).toEqual([]);
  });

  test('prune sweeps stale temp files left by crashed writes', async () => {
    const stale = path.join(t.ctx.paths.rasters, 'dead.bin.123.abc.tmp');
    const fresh = path.join(t.ctx.paths.rasters, 'live.bin.123.def.tmp');
    fs.writeFileSync(stale, 'x');
    fs.writeFileSync(fresh, 'x');
    const old = new Date(Date.now() - 2 * 3_600_000);
    fs.utimesSync(stale, old, old);
    await t.ctx.rasters.prune(1 << 30);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});

describe('images', () => {
  test('clone copies the blob and edits atomically; saveEdits rejects invalid edits with 400', async () => {
    const doc = t.ctx.docs.create('# A');
    const img = await t.ctx.images.ingest(doc.id, await solidPng(100, 100));
    const copy = t.ctx.images.clone(img.id, doc.id);
    expect(copy.id).not.toBe(img.id);
    expect(t.ctx.images.record(copy.id).blobSha).toBe(t.ctx.images.record(img.id).blobSha);
    expect(code(() => t.ctx.images.saveEdits(img.id, { version: 2, crop: null, annotations: 'nope' } as never, 1))).toBe(400);
  });
});
