import { describe, expect, test } from 'vitest';
import {
  bounds,
  describeEditsChange,
  fnv1a,
  hitTest,
  intersects,
  mulberry32,
  overlaySpec,
  overlaySvg,
  rasterKey,
  stableStringify,
  topmostAt,
  translate,
} from '@truppermd/annotations';
import type { Annotation, ImageEdits } from '@truppermd/shared';

const rect = (id: string, x: number, y: number, w: number, h: number, fill: string | null = null): Annotation => ({
  id, type: 'rect', x, y, w, h, stroke: '#FF0000', strokeWidth: 4, fill,
});
const ellipse = (id: string, x: number, y: number, w: number, h: number, fill: string | null = null): Annotation => ({
  id, type: 'ellipse', x, y, w, h, stroke: '#00FF00', strokeWidth: 4, fill,
});
const arrow: Annotation = { id: 'ar', type: 'arrow', x1: 0, y1: 0, x2: 100, y2: 0, stroke: '#000000', strokeWidth: 4, head: 'end' };
const line: Annotation = { id: 'ln', type: 'line', x1: 0, y1: 0, x2: 0, y2: 100, stroke: '#000000', strokeWidth: 2 };
const step: Annotation = { id: 'st', type: 'step', x: 50, y: 50, n: 3, color: '#2255FF', size: 30 };
const text = (t: string): Annotation => ({
  id: 'tx', type: 'text', x: 10, y: 10, text: t, fontSize: 20, color: '#111111', style: 'box', background: '#FFFF00', w: 100, h: 30,
});
const redact: Annotation = { id: 'rd', type: 'redact', x: 0, y: 0, w: 20, h: 20, mode: 'pixelate', strength: 2 };
const edits = (annotations: Annotation[], crop: ImageEdits['crop'] = null): ImageEdits => ({ version: 2, crop, annotations });

describe('hitTest', () => {
  test('outline rect: edge hits, centre misses', () => {
    const r = rect('r', 10, 10, 100, 100);
    expect(hitTest(r, 10, 50, 2)).toBe(true);
    expect(hitTest(r, 110, 50, 2)).toBe(true);
    expect(hitTest(r, 50, 10, 2)).toBe(true);
    expect(hitTest(r, 60, 60, 2)).toBe(false);
    expect(hitTest(r, 200, 200, 2)).toBe(false);
    expect(hitTest(r, 10, 300, 2)).toBe(false);
  });
  test('filled rect: interior hits', () => {
    expect(hitTest(rect('r', 10, 10, 100, 100, '#000000'), 60, 60, 2)).toBe(true);
    expect(hitTest(rect('r', 10, 10, 100, 100, '#000000'), 120, 60, 2)).toBe(false);
  });
  test('ellipse outline vs fill', () => {
    const e = ellipse('e', 0, 0, 100, 50);
    expect(hitTest(e, 0, 25, 1)).toBe(true);
    expect(hitTest(e, 50, 0, 1)).toBe(true);
    expect(hitTest(e, 50, 25, 1)).toBe(false);
    expect(hitTest(ellipse('e', 0, 0, 100, 50, '#000000'), 50, 25, 1)).toBe(true);
    expect(hitTest(ellipse('e', 0, 0, 0, 50), 0, 25, 1)).toBe(false);
  });
  test('line/arrow use distance to segment', () => {
    expect(hitTest(arrow, 50, 3, 2)).toBe(true);
    expect(hitTest(arrow, 50, 10, 2)).toBe(false);
    expect(hitTest(arrow, 110, 0, 2)).toBe(false);
    expect(hitTest(line, 1, 50, 1)).toBe(true);
  });
  test('step badge, text and redact boxes', () => {
    expect(hitTest(step, 60, 60, 0)).toBe(true);
    expect(hitTest(step, 70, 70, 0)).toBe(false);
    expect(hitTest(text('hi'), 50, 20, 0)).toBe(true);
    expect(hitTest(text('hi'), 150, 20, 0)).toBe(false);
    expect(hitTest(redact, 10, 10, 0)).toBe(true);
    expect(hitTest(redact, 25, 10, 0)).toBe(false);
  });
});

describe('topmostAt / z-order', () => {
  test('last annotation in the array wins', () => {
    const a = rect('below', 0, 0, 100, 100, '#000000');
    const b = rect('above', 50, 50, 100, 100, '#FFFFFF');
    expect(topmostAt([a, b], 75, 75, 0)?.id).toBe('above');
    expect(topmostAt([b, a], 75, 75, 0)?.id).toBe('below');
    expect(topmostAt([a, b], 25, 25, 0)?.id).toBe('below');
    expect(topmostAt([a, b], 500, 500, 0)).toBeNull();
  });
});

describe('geometry helpers', () => {
  test('bounds and translate', () => {
    expect(bounds({ ...arrow, x1: 100, x2: 0, y2: 40 } as Annotation)).toEqual({ x: 0, y: 0, w: 100, h: 40 });
    expect(bounds(step)).toEqual({ x: 35, y: 35, w: 30, h: 30 });
    expect(translate(arrow, 5, 6)).toMatchObject({ x1: 5, y1: 6, x2: 105, y2: 6 });
    expect(translate(rect('r', 1, 2, 3, 4), 1, 1)).toMatchObject({ x: 2, y: 3, w: 3, h: 4 });
  });
  test('intersects crop', () => {
    expect(intersects(rect('r', 0, 0, 10, 10), { x: 100, y: 100, w: 10, h: 10 })).toBe(false);
    expect(intersects(rect('r', 95, 95, 10, 10), { x: 100, y: 100, w: 10, h: 10 })).toBe(true);
  });
});

describe('overlay rendering', () => {
  test('text annotations are escaped — markup becomes inert text', () => {
    const svg = overlaySvg(edits([text('<script>alert(1)</script>\n"x" & <img onerror=1>')]), 400, 300);
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<img');
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(svg).toContain('&amp;');
    // Two lines → two tspans.
    expect(svg.match(/<tspan/g)?.length).toBe(2);
  });
  test('crop becomes the viewBox; no crop uses the full image', () => {
    expect(overlaySpec(edits([], { x: 10, y: 20, w: 30, h: 40 }), 100, 100).viewBox).toBe('10 20 30 40');
    expect(overlaySpec(edits([]), 100, 80).viewBox).toBe('0 0 100 80');
    expect(overlaySvg(edits([], { x: 10, y: 20, w: 30, h: 40 }), 100, 100)).toContain('viewBox="10 20 30 40"');
  });
  test('redactions never appear in the overlay (they are baked into the raster)', () => {
    const spec = overlaySpec(edits([redact, rect('r', 1, 1, 5, 5)]), 100, 100);
    expect(spec.elements).toHaveLength(1);
    expect(spec.elements[0]!.tag).toBe('rect');
  });
  test('every annotation type renders and arrows have heads', () => {
    const spec = overlaySpec(edits([rect('r', 1, 1, 5, 5), ellipse('e', 1, 1, 5, 5), arrow, line, step, text('a')]), 200, 200);
    expect(spec.elements.map((e) => e.tag)).toEqual(['rect', 'ellipse', 'g', 'g', 'g', 'g']);
    expect(spec.elements[2]!.children!.some((c) => c.tag === 'polygon')).toBe(true);
    expect(spec.elements[3]!.children!.some((c) => c.tag === 'polygon')).toBe(false);
  });
  test('output is deterministic', () => {
    const e = edits([rect('r', 1.234567, 1, 5, 5), arrow, step, text('x')]);
    expect(overlaySvg(e, 300, 200)).toBe(overlaySvg(structuredClone(e), 300, 200));
  });
});

describe('rasterKey', () => {
  const base = edits([rect('r', 1, 1, 5, 5), redact], { x: 0, y: 0, w: 50, h: 50 });
  test('vector-only changes do not change the key', () => {
    const moved = edits([rect('r', 30, 30, 5, 5), arrow, redact], base.crop);
    expect(rasterKey(moved)).toBe(rasterKey(base));
  });
  test('crop and redaction changes do', () => {
    expect(rasterKey(edits(base.annotations, { x: 1, y: 0, w: 50, h: 50 }))).not.toBe(rasterKey(base));
    expect(rasterKey(edits(base.annotations, null))).not.toBe(rasterKey(base));
    expect(rasterKey(edits([rect('r', 1, 1, 5, 5), { ...redact, x: 1 } as Annotation], base.crop))).not.toBe(rasterKey(base));
    expect(rasterKey(edits([rect('r', 1, 1, 5, 5), { ...redact, mode: 'blur' } as Annotation], base.crop))).not.toBe(rasterKey(base));
    expect(rasterKey(edits([rect('r', 1, 1, 5, 5)], base.crop))).not.toBe(rasterKey(base));
  });
  test('independent of key order', () => {
    const rev = (o: unknown): unknown =>
      Array.isArray(o) ? o.map(rev) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, rev(v)])) : o;
    const shuffled = rev(base) as ImageEdits;
    expect(Object.keys(shuffled)).toEqual([...Object.keys(base)].reverse());
    expect(rasterKey(shuffled)).toBe(rasterKey(base));
  });
});

describe('hash helpers', () => {
  test('stableStringify sorts keys and drops undefined', () => {
    expect(stableStringify({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[2,{"y":2,"z":1}]},"b":1}');
  });
  test('seeded PRNG is reproducible', () => {
    const a = mulberry32(fnv1a('seed'));
    const b = mulberry32(fnv1a('seed'));
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(fnv1a('a')).not.toBe(fnv1a('b'));
  });
  test('describeEditsChange', () => {
    const before = edits([rect('a', 0, 0, 1, 1), rect('b', 0, 0, 1, 1)]);
    const after = edits([rect('a', 5, 0, 1, 1), rect('c', 0, 0, 1, 1)], { x: 0, y: 0, w: 5, h: 5 });
    expect(describeEditsChange(before, after)).toEqual(['+1 annotation', '−1 annotation', '1 edited', 'cropped']);
    expect(describeEditsChange(after, edits(after.annotations))).toEqual(['crop reset']);
  });
});

describe('hardening (review fixes)', () => {
  test('overlay: className is escaped, text keeps spaces and drops control characters / CR', () => {
    const e = (a: Annotation): ImageEdits => ({ version: 2, crop: null, annotations: [a] });
    expect(overlaySvg(e(rect('r', 0, 0, 5, 5)), 100, 100, 'x" onload="alert(1)')).not.toContain('" onload="');
    const svg = overlaySvg(e(text('a  b\r\nc\u0000d\u000be')), 100, 100);
    expect(svg).toContain('white-space:pre');
    expect(svg).toContain('a  b');
    expect(svg).not.toMatch(/\u0000|\u000b|\r/);
    expect(svg).toContain('>cd');
  });
  test('ellipse outline hit band has the same pixel width along both axes', () => {
    const el = ellipse('e', 0, 0, 400, 40); // very elongated
    // 10px outside the top/bottom outline is a miss with tolerance 2 …
    expect(hitTest(el, 200, -10, 2)).toBe(false);
    // … and 10px outside the far left/right end is a miss too (the old /min(rx,ry) made it a hit).
    expect(hitTest(el, -10, 20, 2)).toBe(false);
    expect(hitTest(el, 0, 20, 2)).toBe(true);
    expect(hitTest(el, 200, 0, 2)).toBe(true);
  });
  test('stableStringify handles Date values', () => {
    expect(stableStringify({ d: new Date(0) })).toBe('{"d":"1970-01-01T00:00:00.000Z"}');
  });
});
