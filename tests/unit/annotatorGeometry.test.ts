import { beforeAll, describe, expect, test, vi } from 'vitest';
import { COALESCE_MS, commit, createHistory } from '../../apps/web/src/annotator/history.ts';
import { enforceMin, handleAt, resizeBoxFit } from '../../apps/web/src/annotator/geom.ts';
import { tidy } from '../../apps/web/src/annotator/geom.ts';
import { createAnnotatorStore, nextStep, remeasure, styleTargetOf } from '../../apps/web/src/annotator/store.ts';
import type { Annotation, ImageEdits } from '@truppermd/shared';

const rect = (id: string): Annotation => ({ id, type: 'rect', x: 10, y: 10, w: 40, h: 30, stroke: '#f00', strokeWidth: 4, fill: null });
const text = (id: string): Annotation => ({ id, type: 'text', x: 10, y: 10, text: 'hi', fontSize: 20, style: 'plain', color: '#f00', background: null, w: 30, h: 26 });
const edits = (annotations: Annotation[]): ImageEdits => ({ version: 2, crop: null, annotations });
const make = (annotations: Annotation[]) => createAnnotatorStore('img', 800, 600, edits(annotations));

describe('resizeBoxFit (aspect-locked crop)', () => {
  const ratio = 16 / 9;
  const W = 1000;
  const H = 800;
  const aspect = (b: { w: number; h: number }) => b.w / b.h;

  test('a corner dragged past the image edge keeps the ratio and stays inside', () => {
    const b = resizeBoxFit({ x: 100, y: 100, w: 320, h: 180 }, 'se', { x: 2000, y: 900 }, ratio, W, H);
    expect(aspect(b)).toBeCloseTo(ratio, 5);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(W + 1e-6);
    expect(b.y + b.h).toBeLessThanOrEqual(H + 1e-6);
  });

  test('an edge handle near a border grows the other axis only as far as the image allows', () => {
    const b = resizeBoxFit({ x: 400, y: 20, w: 320, h: 180 }, 'e', { x: 990, y: 110 }, ratio, W, H);
    expect(aspect(b)).toBeCloseTo(ratio, 5);
    expect(b.y).toBeGreaterThanOrEqual(-1e-6);
    expect(b.y + b.h).toBeLessThanOrEqual(H + 1e-6);
  });

  test('a drag that already fits is returned as is', () => {
    const b = resizeBoxFit({ x: 100, y: 100, w: 160, h: 90 }, 'se', { x: 420, y: 280 }, ratio, W, H);
    expect(b.x + b.w).toBeCloseTo(420, 5);
    expect(aspect(b)).toBeCloseTo(ratio, 5);
  });
});

describe('enforceMin / handleAt', () => {
  test('a resize can never collapse a side; the opposite edge stays put', () => {
    const orig = { x: 100, y: 100, w: 50, h: 50 };
    const b = enforceMin({ x: 150, y: 100, w: 0, h: 50 }, orig, 'w', 4);
    expect(b.w).toBe(4);
    expect(b.x + b.w).toBe(150);
  });

  test('on a tiny box the corner wins over an overlapping edge handle', () => {
    expect(handleAt({ x: 0, y: 0, w: 4, h: 4 }, { x: 0, y: 0 }, 9)).toBe('nw');
    expect(handleAt({ x: 0, y: 0, w: 4, h: 4 }, { x: 4, y: 4 }, 9)).toBe('se');
    expect(handleAt({ x: 0, y: 0, w: 200, h: 100 }, { x: 100, y: 0 }, 9)).toBe('n');
    expect(handleAt({ x: 0, y: 0, w: 200, h: 100 }, { x: 100, y: 50 }, 9)).toBeNull();
  });
});

describe('history coalescing', () => {
  test('same key within the window merges; no key never merges', () => {
    let h = createHistory(edits([]));
    h = commit(h, edits([rect('a')]), undefined, 0);
    h = commit(h, edits([rect('a'), rect('b')]), 'k', 100);
    h = commit(h, edits([rect('a'), rect('b'), rect('c')]), 'k', 100 + COALESCE_MS - 1);
    expect(h.past).toHaveLength(2); // initial + after 'a'; the two keyed commits merged
    const h2 = commit(h, edits([]), undefined, 200);
    expect(h2.past).toHaveLength(3);
  });
});

describe('store behaviour', () => {
  // measureText needs a canvas; without a 2D context it falls back to a width estimate.
  beforeAll(() => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
  });

  test('closing the text editor without a change adds no undo step and keeps redo', () => {
    const measured = tidy(remeasure(text('t') as Extract<Annotation, { type: 'text' }>)); // as the editor stores it
    const s = make([measured]);
    s.actions.replaceAnnotation({ ...rect('r') }); // creates one undo step
    s.actions.undo(); // redo is now available
    expect(s.getState().hist.future).toHaveLength(1);
    const before = s.getState().hist.past.length;
    s.actions.startText('t', false, measured);
    s.actions.commitText();
    expect(s.getState().hist.past).toHaveLength(before);
    expect(s.getState().hist.future).toHaveLength(1);
  });

  test('committing changed text is one undo step', () => {
    const s = make([text('t')]);
    s.actions.startText('t', false, text('t') as never);
    s.actions.updateText('changed');
    s.actions.commitText();
    expect(s.getState().hist.past).toHaveLength(1);
    expect((s.getState().hist.present.annotations[0] as { text: string }).text).toBe('changed');
  });

  test('redo while editing re-reads the committed history', () => {
    const s = make([text('t')]);
    s.actions.replaceAnnotation(rect('r'));
    s.actions.undo();
    s.actions.startText('t', false, text('t') as never);
    s.actions.updateText('edited');
    s.actions.redo(); // commits the text first, then redoes: the redo branch was cleared by the commit
    expect(s.getState().hist.present.annotations.some((a) => a.type === 'text' && a.text === 'edited')).toBe(true);
  });

  test('styleTargetOf: selection wins, then the active tool, none for select/crop', () => {
    const s = make([rect('a')]);
    expect(styleTargetOf(s.getState())).toBeNull();
    s.actions.setTool('arrow');
    expect(styleTargetOf(s.getState())).toBe('arrow');
    s.actions.setTool('select');
    s.actions.select('a');
    expect(styleTargetOf(s.getState())).toBe('rect');
    expect(s.actions.styleTarget()).toBe('rect');
  });

  test('abortGesture bumps the nonce the stage listens to', () => {
    const s = make([]);
    const n = s.getState().gestureNonce;
    s.actions.abortGesture();
    expect(s.getState().gestureNonce).toBe(n + 1);
  });

  test('restyling one selection coalesces, a different selection does not', () => {
    const s = make([rect('a'), rect('b')]);
    s.actions.select('a');
    s.actions.setColor('#00ff00');
    s.actions.setColor('#0000ff');
    expect(s.getState().hist.past).toHaveLength(1);
    s.actions.selectMany(['a', 'b']);
    s.actions.setColor('#123456');
    expect(s.getState().hist.past).toHaveLength(2);
  });

  test('nextStep stops at 999', () => {
    expect(nextStep([{ id: 's', type: 'step', x: 0, y: 0, n: 999, color: '#f00', size: 20 }])).toBe(999);
  });
});
