import { describe, expect, test } from 'vitest';
import {
  CloneImageSchema,
  CreateExportSchema,
  EMPTY_EDITS,
  MAX_MARKDOWN_BYTES,
  UnsupportedEditsVersion,
  DISPLAY_WIDTH_BUCKETS,
  FIGURE_RESERVED_PX,
  ImageEditsSchema,
  PRINT_DPI,
  SaveDocumentSchema,
  bucketWidth,
  contentBoxPx,
  imageIdFromUrl,
  imageUrl,
  migrateEdits,
  normalizeCrop,
  printFigureBox,
  printRasterWidth,
  visibleRect,
  type Annotation,
} from '@truppermd/shared';

const rect = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'r1',
  type: 'rect',
  x: 10,
  y: 10,
  w: 50,
  h: 40,
  stroke: '#FF0000',
  strokeWidth: 4,
  fill: null,
  ...over,
});

describe('ImageEditsSchema', () => {
  test('accepts a valid v2 payload', () => {
    expect(ImageEditsSchema.safeParse({ version: 2, crop: { x: 0, y: 0, w: 10, h: 10 }, annotations: [rect()] }).success).toBe(true);
  });
  test.each([
    ['wrong version', { version: 1, crop: null, annotations: [] }],
    ['missing version', { crop: null, annotations: [] }],
    ['> 500 annotations', { version: 2, crop: null, annotations: Array.from({ length: 501 }, (_, i) => rect({ id: `a${i}` })) }],
    ['NaN coord', { version: 2, crop: null, annotations: [rect({ x: Number.NaN })] }],
    ['Infinity coord', { version: 2, crop: null, annotations: [rect({ y: Number.POSITIVE_INFINITY })] }],
    ['huge coord', { version: 2, crop: null, annotations: [rect({ x: 1e9 })] }],
    ['negative size', { version: 2, crop: null, annotations: [rect({ w: -1 })] }],
    ['bad colour', { version: 2, crop: null, annotations: [rect({ stroke: 'red' })] }],
    ['css injection colour', { version: 2, crop: null, annotations: [rect({ stroke: '#fff;x' })] }],
    ['unknown type', { version: 2, crop: null, annotations: [rect({ type: 'script' })] }],
    ['empty id', { version: 2, crop: null, annotations: [rect({ id: '' })] }],
    ['zero-size crop', { version: 2, crop: { x: 0, y: 0, w: 0, h: 10 }, annotations: [] }],
    ['negative crop origin', { version: 2, crop: { x: -5, y: 0, w: 10, h: 10 }, annotations: [] }],
    ['redact strength 4', { version: 2, crop: null, annotations: [{ id: 'z', type: 'redact', x: 0, y: 0, w: 1, h: 1, mode: 'blur', strength: 4 }] }],
    ['text too long', { version: 2, crop: null, annotations: [{ id: 't', type: 'text', x: 0, y: 0, text: 'x'.repeat(2001), fontSize: 20, color: '#000000', background: null, w: 1, h: 1 }] }],
  ])('rejects %s', (_n, value) => {
    expect(ImageEditsSchema.safeParse(value).success).toBe(false);
  });
  test('exactly 500 annotations is allowed', () => {
    const v = { version: 2, crop: null, annotations: Array.from({ length: 500 }, (_, i) => rect({ id: `a${i}` })) };
    expect(ImageEditsSchema.safeParse(v).success).toBe(true);
  });
});

describe('request schemas', () => {
  test('SaveDocumentSchema requires an integer baseRev', () => {
    expect(SaveDocumentSchema.safeParse({ markdown: 'x', baseRev: 1.5 }).success).toBe(false);
    expect(SaveDocumentSchema.safeParse({ markdown: 'x' }).success).toBe(false);
    expect(SaveDocumentSchema.safeParse({ markdown: 'x', baseRev: 0 }).success).toBe(true);
  });
  test('CreateExportSchema defaults to A4 and rejects unknown sizes', () => {
    expect(CreateExportSchema.parse({}).pageSize).toBe('A4');
    expect(CreateExportSchema.safeParse({ pageSize: 'A3' }).success).toBe(false);
  });
  test('markdown size is limited in UTF-8 bytes, not UTF-16 units', () => {
    const fits = 'a'.repeat(MAX_MARKDOWN_BYTES);
    expect(SaveDocumentSchema.safeParse({ markdown: fits, baseRev: 0 }).success).toBe(true);
    // 1M two-byte chars = 2 MiB of bytes + 1 more byte → over the limit although far below 2M code units.
    const multibyte = 'é'.repeat(MAX_MARKDOWN_BYTES / 2) + 'a';
    expect(multibyte.length).toBeLessThan(MAX_MARKDOWN_BYTES);
    expect(SaveDocumentSchema.safeParse({ markdown: multibyte, baseRev: 0 }).success).toBe(false);
  });
  test('image url and id schemas share one strict UUID shape', () => {
    expect(imageIdFromUrl('/api/images/' + '-'.repeat(36))).toBeNull();
    expect(imageIdFromUrl('/api/images/0B7D1A3E-1111-4222-8333-444455556666')).toBeNull();
    expect(CloneImageSchema.safeParse({ documentId: '-'.repeat(36) }).success).toBe(false);
    expect(CloneImageSchema.safeParse({ documentId: '0b7d1a3e-1111-4222-8333-444455556666' }).success).toBe(true);
  });
  test('printFigureBox tolerates NaN fractions and empty images', () => {
    expect(printFigureBox(800, 600, 'A4', Number.NaN)).toEqual(printFigureBox(800, 600, 'A4', 1));
    expect(printFigureBox(0, 0, 'A4')).toEqual({ width: 0, height: 0 });
  });
  test('image url helpers', () => {
    const id = '0b7d1a3e-1111-4222-8333-444455556666';
    expect(imageIdFromUrl(imageUrl(id))).toBe(id);
    expect(imageIdFromUrl(`${imageUrl(id)}?rev=3#x`)).toBe(id);
    expect(imageIdFromUrl('https://evil.test/api/images/' + id)).toBeNull();
    expect(imageIdFromUrl('./images/a.png')).toBeNull();
  });
});

describe('migrateEdits', () => {
  test('v1 → v2: blur → redact, arrow gets head, text gets style', () => {
    const v1 = {
      version: 1,
      annotations: [
        { id: 'b', type: 'blur', x: 1, y: 2, w: 3, h: 4, strength: 2 },
        { id: 'a', type: 'arrow', x1: 0, y1: 0, x2: 10, y2: 10, stroke: '#000000', strokeWidth: 2 },
        { id: 't1', type: 'text', x: 0, y: 0, text: 'hi', fontSize: 20, color: '#000000', background: '#FFFFFF', w: 10, h: 10 },
        { id: 't2', type: 'text', x: 0, y: 0, text: 'hi', fontSize: 20, color: '#000000', background: null, w: 10, h: 10 },
      ],
    };
    const v2 = migrateEdits(v1);
    expect(v2.version).toBe(2);
    expect(v2.crop).toBeNull();
    const [b, a, t1, t2] = v2.annotations as Annotation[];
    expect(b).toMatchObject({ type: 'redact', mode: 'blur', strength: 2 });
    expect(a).toMatchObject({ type: 'arrow', head: 'end' });
    expect(t1).toMatchObject({ type: 'text', style: 'box' });
    expect(t2).toMatchObject({ type: 'text', style: 'plain' });
  });
  test('idempotent on v2 and on its own output', () => {
    const v2 = migrateEdits({ version: 1, crop: { x: 1, y: 1, w: 5, h: 5 }, annotations: [] });
    expect(migrateEdits(v2)).toEqual(v2);
    expect(migrateEdits(migrateEdits(v2))).toEqual(v2);
  });
  test('null / undefined / empty object give fresh empty edits (never the shared frozen constant)', () => {
    for (const raw of [null, undefined, {}]) {
      const e = migrateEdits(raw);
      expect(e).toEqual({ version: 2, crop: null, annotations: [] });
      expect(e).not.toBe(EMPTY_EDITS);
      expect(Object.isFrozen(e.annotations)).toBe(false);
    }
  });
  test('unknown versions and unversioned data with content throw a typed error', () => {
    expect(() => migrateEdits({ version: 3, crop: null, annotations: [] })).toThrow(UnsupportedEditsVersion);
    expect(() => migrateEdits({ crop: null, annotations: [] })).toThrow(UnsupportedEditsVersion);
    expect(() => migrateEdits('garbage')).toThrow();
  });
  test('minimal v1 data (no strength, background or text box) still migrates', () => {
    const v2 = migrateEdits({
      version: 1,
      annotations: [
        { id: 'b', type: 'blur', x: 0, y: 0, w: 5, h: 5 },
        { id: 't', type: 'text', x: 0, y: 0, text: 'hello\nworld!', fontSize: 20, color: '#000000' },
      ],
    });
    const [b, t] = v2.annotations as Annotation[];
    expect(b).toMatchObject({ type: 'redact', mode: 'blur', strength: 2 });
    expect(t).toMatchObject({ type: 'text', style: 'plain', background: null });
    expect((t as { w: number; h: number }).w).toBeGreaterThan(0);
    expect((t as { w: number; h: number }).h).toBeGreaterThan(0);
  });
  test('duplicate ids in stored data are renamed on load, but rejected on input', () => {
    const dup = { version: 2, crop: null, annotations: [rect({ id: 'same' }), rect({ id: 'same' })] };
    expect(ImageEditsSchema.safeParse(dup).success).toBe(false);
    const loaded = migrateEdits(dup);
    expect(new Set(loaded.annotations.map((a) => a.id)).size).toBe(2);
  });
  test('EMPTY_EDITS is deeply frozen', () => {
    expect(Object.isFrozen(EMPTY_EDITS)).toBe(true);
    expect(Object.isFrozen(EMPTY_EDITS.annotations)).toBe(true);
  });
});

describe('normalizeCrop / visibleRect', () => {
  test('null stays null; full-image crop becomes null', () => {
    expect(normalizeCrop(null, 100, 50)).toBeNull();
    expect(normalizeCrop({ x: 0, y: 0, w: 100, h: 50 }, 100, 50)).toBeNull();
    expect(normalizeCrop({ x: 0, y: 0, w: 500, h: 500 }, 100, 50)).toBeNull();
  });
  test('clamps to bounds and rounds', () => {
    expect(normalizeCrop({ x: 90.4, y: 10.6, w: 50, h: 100 }, 100, 50)).toEqual({ x: 90, y: 11, w: 10, h: 39 });
    expect(normalizeCrop({ x: 500, y: 500, w: 10, h: 10 }, 100, 50)).toEqual({ x: 99, y: 49, w: 1, h: 1 });
    expect(normalizeCrop({ x: 10, y: 10, w: 0.2, h: 0.2 }, 100, 50)).toEqual({ x: 10, y: 10, w: 1, h: 1 });
  });
  test('visibleRect falls back to the full image', () => {
    expect(visibleRect({ version: 2, crop: null, annotations: [] }, 30, 20)).toEqual({ x: 0, y: 0, w: 30, h: 20 });
    expect(visibleRect({ version: 2, crop: { x: 5, y: 5, w: 10, h: 10 }, annotations: [] }, 30, 20)).toEqual({ x: 5, y: 5, w: 10, h: 10 });
  });
});

describe('print layout', () => {
  for (const size of ['A4', 'Letter'] as const) {
    const box = contentBoxPx(size);
    test(`${size}: tall 1920×3740 fits one page height minus the reserve`, () => {
      const f = printFigureBox(1920, 3740, size);
      expect(f.height).toBeLessThanOrEqual(box.h - FIGURE_RESERVED_PX + 0.01);
      expect(f.width).toBeLessThanOrEqual(box.w);
      expect(f.width / f.height).toBeCloseTo(1920 / 3740, 2);
    });
    test(`${size}: 4K fits the content width with its aspect ratio`, () => {
      const f = printFigureBox(3840, 2160, size);
      expect(f.width).toBeCloseTo(box.w, 1);
      expect(f.height).toBeCloseTo((box.w * 2160) / 3840, 1);
    });
    test(`${size}: small images are never upscaled`, () => {
      expect(printFigureBox(200, 100, size)).toEqual({ width: 200, height: 100 });
    });
  }
  test('printRasterWidth targets 300 dpi but never exceeds the source', () => {
    expect(printRasterWidth(600, 10_000)).toBe(Math.ceil((600 / 96) * PRINT_DPI));
    expect(printRasterWidth(600, 1000)).toBe(1000);
  });
  test('bucketWidth', () => {
    expect(bucketWidth(undefined, 3000)).toBe(3000);
    expect(bucketWidth(5000, 3000)).toBe(3000);
    expect(bucketWidth(700, 3000)).toBe(960);
    expect(bucketWidth(640, 3000)).toBe(640);
    expect(bucketWidth(1, 3000)).toBe(640);
    expect(bucketWidth(2000, 2100)).toBe(2100);
    expect(bucketWidth(3000, 5000)).toBe(3840);
    for (const b of DISPLAY_WIDTH_BUCKETS) expect(bucketWidth(b, 10_000)).toBe(b);
  });
});

describe('displayWidth', () => {
  test('printFigureBox scales to the fraction, never upscales, ignores out-of-range fractions', () => {
    const full = printFigureBox(2000, 500, 'A4');
    const half = printFigureBox(2000, 500, 'A4', 0.5);
    expect(half.width).toBeCloseTo(full.width / 2, 1);
    expect(half.height).toBeCloseTo(full.height / 2, 1);
    expect(printFigureBox(100, 50, 'A4', 0.9).width).toBe(100);
    expect(printFigureBox(2000, 500, 'A4', 7)).toEqual(full);
  });
  test('normalizeDisplayWidth: rounds, clamps, drops full width', async () => {
    const { normalizeDisplayWidth } = await import('@truppermd/shared');
    expect(normalizeDisplayWidth(undefined)).toBeUndefined();
    expect(normalizeDisplayWidth(1)).toBeUndefined();
    expect(normalizeDisplayWidth(0.996)).toBeUndefined();
    expect(normalizeDisplayWidth(0.504)).toBe(0.5);
    expect(normalizeDisplayWidth(0.01)).toBe(0.2);
    expect(normalizeDisplayWidth(NaN)).toBeUndefined();
  });
  test('rasterKey ignores displayWidth', async () => {
    const { rasterKey } = await import('@truppermd/annotations');
    const base = { version: 2 as const, crop: null, annotations: [] };
    expect(rasterKey({ ...base, displayWidth: 0.4 })).toBe(rasterKey(base));
  });
});
