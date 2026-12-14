import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Annotation, ImageEdits } from '@truppermd/shared';
import { buildBaseRaster, RasterCache, type RasterSource } from '../../apps/server/src/render/baseRaster.ts';
import { makeCtx, noisePng, sampleImage, type TestCtx } from '../helpers.ts';

let t: TestCtx;
beforeEach(() => {
  t = makeCtx();
});
afterEach(() => t.cleanup());

async function source(buf: Buffer): Promise<RasterSource> {
  const m = await sharp(buf).metadata();
  const sha = await t.ctx.blobs.put(buf);
  const stats = await sharp(buf).stats();
  return { blobSha: sha, mime: `image/${m.format === 'jpeg' ? 'jpeg' : m.format}`, width: m.width!, height: m.height!, hasAlpha: !!m.hasAlpha && !stats.isOpaque };
}
const edits = (annotations: Annotation[] = [], crop: ImageEdits['crop'] = null): ImageEdits => ({ version: 2, crop, annotations });
const redact = (mode: 'pixelate' | 'blur' | 'blackout', x: number, y: number, w: number, h: number, id = 'rd', strength = 2): Annotation => ({
  id, type: 'redact', x, y, w, h, mode, strength,
});

async function raw(buf: Buffer) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}
/** Mean absolute per-channel difference and the region's luminance stdev. */
function regionStats(a: { data: Buffer; w: number }, b: { data: Buffer; w: number } | null, x: number, y: number, w: number, h: number) {
  let diff = 0;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * a.w + xx) * 4;
      const l = (a.data[i]! + a.data[i + 1]! + a.data[i + 2]!) / 3;
      sum += l;
      sum2 += l * l;
      if (b) for (let c = 0; c < 3; c++) diff += Math.abs(a.data[i + c]! - b.data[(yy * b.w + xx) * 4 + c]!);
      n++;
    }
  }
  const mean = sum / n;
  return { diff: diff / (n * 3), stdev: Math.sqrt(sum2 / n - mean * mean), mean };
}

describe('redaction raster', () => {
  test('pixelate destroys detail inside the region and leaves outside pixels intact', async () => {
    const png = await noisePng(400, 300);
    const src = await source(png);
    const R = { x: 100, y: 80, w: 160, h: 120 };
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([redact('pixelate', R.x, R.y, R.w, R.h)]));
    expect(out.mime).toBe('image/png');
    expect([out.width, out.height]).toEqual([400, 300]);
    const o = await raw(png);
    const r = await raw(out.data);
    const inside = regionStats(r, o, R.x, R.y, R.w, R.h);
    const orig = regionStats(o, null, R.x, R.y, R.w, R.h);
    expect(inside.diff).toBeGreaterThan(30);
    expect(inside.stdev).toBeLessThan(orig.stdev * 0.5);
    // Outside the region: byte-identical pixels.
    expect(regionStats(r, o, 0, 0, 400, R.y).diff).toBe(0);
    expect(regionStats(r, o, 0, R.y + R.h, 400, 300 - R.y - R.h).diff).toBe(0);
    expect(regionStats(r, o, R.x + R.w, R.y, 400 - R.x - R.w, R.h).diff).toBe(0);
  });

  test('pixelate is deterministic, and seeded per annotation id', async () => {
    const src = await source(await noisePng(300, 200));
    const e = edits([redact('pixelate', 10, 10, 200, 150)]);
    const a = await buildBaseRaster(t.ctx.blobs, src, e);
    const b = await buildBaseRaster(t.ctx.blobs, src, structuredClone(e));
    expect(a.data.equals(b.data)).toBe(true);
    const c = await buildBaseRaster(t.ctx.blobs, src, edits([redact('pixelate', 10, 10, 200, 150, 'other-id')]));
    expect(c.data.equals(a.data)).toBe(false);
  });

  test('blur mode changes the region', async () => {
    const png = await noisePng(300, 200);
    const src = await source(png);
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([redact('blur', 50, 50, 100, 100, 'b', 3)]));
    const s = regionStats(await raw(out.data), await raw(png), 60, 60, 80, 80);
    expect(s.diff).toBeGreaterThan(30);
    expect(s.stdev).toBeLessThan(20);
  });

  test('blackout region is exactly #1C1A16', async () => {
    const src = await source(await noisePng(120, 90));
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([redact('blackout', 20, 10, 50, 40)]));
    const r = await raw(out.data);
    for (const [x, y] of [[20, 10], [69, 49], [45, 30]] as const) {
      const i = (y * r.w + x) * 4;
      expect([r.data[i], r.data[i + 1], r.data[i + 2], r.data[i + 3]]).toEqual([0x1c, 0x1a, 0x16, 255]);
    }
    const j = (9 * r.w + 20) * 4;
    expect([r.data[j], r.data[j + 1], r.data[j + 2]]).not.toEqual([0x1c, 0x1a, 0x16]);
  });

  test('redaction at / beyond the edges is clamped; fully outside is a no-op', async () => {
    const png = await noisePng(100, 80);
    const src = await source(png);
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([redact('pixelate', -50, -50, 100, 100), redact('blackout', 90, 70, 500, 500, 'b2')]));
    expect([out.width, out.height]).toEqual([100, 80]);
    const off = await buildBaseRaster(t.ctx.blobs, src, edits([redact('blackout', 500, 500, 10, 10)]));
    expect(regionStats(await raw(off.data), await raw(png), 0, 0, 100, 80).diff).toBe(0);
  });

  test('crop output dimensions and content; downscale keeps aspect', async () => {
    const png = await noisePng(800, 600);
    const src = await source(png);
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([], { x: 100, y: 50, w: 300, h: 200 }));
    expect([out.width, out.height]).toEqual([300, 200]);
    const m = await sharp(out.data).metadata();
    expect([m.width, m.height]).toEqual([300, 200]);
    const cropRaw = await raw(out.data);
    const o = await raw(png);
    // Top-left pixel of the crop equals source (100, 50).
    const i = (50 * 800 + 100) * 4;
    expect([...cropRaw.data.subarray(0, 3)]).toEqual([...o.data.subarray(i, i + 3)]);
    const small = await buildBaseRaster(t.ctx.blobs, src, edits([], { x: 100, y: 50, w: 300, h: 200 }), 150);
    expect([small.width, small.height]).toEqual([150, 100]);
    // Redaction is applied BEFORE the crop, in original coordinates.
    const both = await buildBaseRaster(t.ctx.blobs, src, edits([redact('blackout', 100, 50, 10, 10)], { x: 100, y: 50, w: 300, h: 200 }));
    expect([...(await raw(both.data)).data.subarray(0, 3)]).toEqual([0x1c, 0x1a, 0x16]);
  });

  test('JPEG stays JPEG without redactions, becomes PNG with them', async () => {
    const jpg = await sharp(await noisePng(200, 100)).jpeg({ quality: 90 }).toBuffer();
    const src = await source(jpg);
    expect(src.mime).toBe('image/jpeg');
    expect((await buildBaseRaster(t.ctx.blobs, src, edits([], { x: 0, y: 0, w: 100, h: 100 }))).mime).toBe('image/jpeg');
    const red = await buildBaseRaster(t.ctx.blobs, src, edits([redact('pixelate', 0, 0, 50, 50)]));
    expect(red.mime).toBe('image/png');
    expect((await sharp(red.data).metadata()).format).toBe('png');
  });

  test('alpha is preserved (and redaction patches are opaque)', async () => {
    const png = sampleImage('03-checkout-visual-audit', 'payment-state-diagram.png');
    const src = await source(png);
    expect(src.hasAlpha).toBe(true);
    const out = await buildBaseRaster(t.ctx.blobs, src, edits([redact('pixelate', 0, 0, 60, 60)], { x: 0, y: 0, w: Math.floor(src.width / 2), h: Math.floor(src.height / 2) }));
    expect(out.mime).toBe('image/png');
    const m = await sharp(out.data).metadata();
    expect(m.hasAlpha).toBe(true);
    const r = await raw(out.data);
    // Inside the redaction: fully opaque.
    for (let y = 0; y < 60; y += 7) for (let x = 0; x < 60; x += 7) expect(r.data[(y * r.w + x) * 4 + 3]).toBe(255);
    // Some transparency survives elsewhere.
    let transparent = 0;
    for (let i = 3; i < r.data.length; i += 4) if (r.data[i]! < 255) transparent++;
    expect(transparent).toBeGreaterThan(0);
  });

  test('output bytes are identical across runs (no metadata, fixed encoder)', async () => {
    const src = await source(await noisePng(500, 400));
    const e = edits([redact('blur', 10, 10, 100, 100), redact('pixelate', 200, 200, 100, 100, 'p')], { x: 5, y: 5, w: 450, h: 350 });
    const a = await buildBaseRaster(t.ctx.blobs, src, e, 300);
    const b = await buildBaseRaster(t.ctx.blobs, src, e, 300);
    expect(a.data.equals(b.data)).toBe(true);
  });
});

describe('RasterCache', () => {
  test('identity detection, disk cache and in-flight dedupe', async () => {
    const src = await source(await noisePng(300, 200));
    expect(RasterCache.isIdentity(src, edits())).toBe(true);
    expect(RasterCache.isIdentity(src, edits(), 300)).toBe(true);
    expect(RasterCache.isIdentity(src, edits(), 100)).toBe(false);
    expect(RasterCache.isIdentity(src, edits([], { x: 1, y: 1, w: 5, h: 5 }))).toBe(false);
    expect(RasterCache.isIdentity(src, edits([redact('blur', 0, 0, 5, 5)]))).toBe(false);

    const e = edits([redact('pixelate', 0, 0, 50, 50)]);
    const [a, b] = await Promise.all([t.ctx.rasters.get(src, e), t.ctx.rasters.get(src, e)]);
    expect(a).toBe(b); // same promise result
    const fresh = new RasterCache(t.ctx.blobs, t.ctx.paths.rasters);
    const c = await fresh.get(src, e);
    expect(c.data.equals(a.data)).toBe(true);
    // Vector-only change → same cache key.
    const withRect = edits([...e.annotations, { id: 'r', type: 'rect', x: 0, y: 0, w: 5, h: 5, stroke: '#000000', strokeWidth: 2, fill: null }]);
    expect(t.ctx.rasters.key(src, withRect)).toBe(t.ctx.rasters.key(src, e));
    expect(t.ctx.rasters.key(src, e, 100)).not.toBe(t.ctx.rasters.key(src, e));
  });
});

describe('RasterCache.prune', () => {
  test('evicts least-recently-used entries until under the cap, keeps the hot one', async () => {
    const cache = t.ctx.rasters;
    const widths = [200, 300, 400, 500];
    const srcBuf = await noisePng(800, 600);
    const src = await source(srcBuf);
    const keys: string[] = [];
    for (const w of widths) {
      await cache.get(src, edits([redact('blackout', 0, 0, 10, 10)]), w);
      keys.push(cache.key(src, edits([redact('blackout', 0, 0, 10, 10)]), w));
    }
    const dir = t.ctx.paths.rasters;
    // Age everything, then touch the first entry via a hit => it becomes most recent.
    const old = new Date(Date.now() - 3600_000);
    for (const k of keys) await (await import('node:fs/promises')).utimes(`${dir}/${k}.bin`, old, old);
    await cache.get(src, edits([redact('blackout', 0, 0, 10, 10)]), widths[0]);
    await new Promise((r) => setTimeout(r, 50));
    const fsp = await import('node:fs/promises');
    const size = async (k: string) => (await fsp.stat(`${dir}/${k}.bin`)).size;
    const hotSize = await size(keys[0]!);
    const evicted = await cache.prune(hotSize + 1);
    expect(evicted).toBe(3);
    const left = (await fsp.readdir(dir)).filter((n) => n.endsWith('.bin'));
    expect(left).toEqual([`${keys[0]}.bin`]);
    expect((await fsp.readdir(dir)).filter((n) => n.endsWith('.json'))).toEqual([`${keys[0]}.json`]);
    // An evicted entry is simply rebuilt.
    const again = await cache.get(src, edits([redact('blackout', 0, 0, 10, 10)]), widths[3]);
    expect(again.width).toBe(500);
    expect(await cache.prune(10 ** 9)).toBe(0);
  });
});
