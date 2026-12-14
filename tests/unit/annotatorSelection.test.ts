import { describe, expect, test, beforeEach } from 'vitest';
import type { Annotation, ImageEdits } from '@truppermd/shared';
import { clearClipboard, createAnnotatorStore, selectionIds } from '../../apps/web/src/annotator/store.ts';

const rect = (id: string, x: number, y: number): Annotation => ({
  id, type: 'rect', x, y, w: 40, h: 30, stroke: '#f00', strokeWidth: 4, fill: null,
});
const step = (id: string, n: number, x: number): Annotation => ({ id, type: 'step', x, y: 10, n, color: '#f00', size: 24 });
const edits = (annotations: Annotation[]): ImageEdits => ({ version: 2, crop: null, annotations });
const make = (annotations: Annotation[], w = 800, h = 600) => createAnnotatorStore('img', w, h, edits(annotations));
const ids = (s: ReturnType<typeof make>) => s.getState().hist.present.annotations.map((a) => a.id);

beforeEach(() => clearClipboard());

describe('multi-selection', () => {
  test('toggle adds and removes, primary is the latest; select() resets to one', () => {
    const s = make([rect('a', 0, 0), rect('b', 100, 0), rect('c', 200, 0)]);
    s.actions.select('a');
    s.actions.toggleSelect('b');
    expect(selectionIds(s.getState())).toEqual(['a', 'b']);
    expect(s.getState().selectedId).toBe('b');
    s.actions.toggleSelect('c');
    s.actions.toggleSelect('b'); // remove the middle one
    expect(selectionIds(s.getState())).toEqual(['a', 'c']);
    s.actions.select('c');
    expect(selectionIds(s.getState())).toEqual(['c']);
    expect(s.getState().extraIds).toEqual([]);
  });

  test('extras never leak: primary changed by another path drops them', () => {
    const s = make([rect('a', 0, 0), rect('b', 100, 0)]);
    s.actions.selectMany(['a', 'b']);
    s.actions.setTool('rect'); // clears the primary
    s.actions.setTool('select');
    s.actions.select('a');
    expect(selectionIds(s.getState())).toEqual(['a']);
  });

  test('delete / nudge / style act on the whole selection as one undo step', () => {
    const s = make([rect('a', 0, 0), rect('b', 100, 0), rect('c', 200, 0)]);
    s.actions.selectMany(['a', 'b']);
    s.actions.nudge(5, 7);
    const at = (id: string) => s.getState().hist.present.annotations.find((x) => x.id === id) as Extract<Annotation, { type: 'rect' }>;
    expect([at('a').x, at('a').y, at('b').x, at('c').x]).toEqual([5, 7, 105, 200]);
    s.actions.setColor('#0f0');
    expect(at('a').stroke).toBe('#0f0');
    expect(at('b').stroke).toBe('#0f0');
    expect(at('c').stroke).toBe('#f00');
    s.actions.undo(); // colour
    s.actions.undo(); // nudge — both rects move back together
    expect([at('a').x, at('b').x]).toEqual([0, 100]);
    s.actions.redo();
    s.actions.redo();
    s.actions.deleteSelected();
    expect(ids(s)).toEqual(['c']);
    expect(selectionIds(s.getState())).toEqual([]);
    s.actions.undo();
    expect(ids(s)).toEqual(['a', 'b', 'c']);
  });

  test('group commit moves everything in one step', () => {
    const s = make([rect('a', 0, 0), rect('b', 100, 0)]);
    s.actions.selectMany(['a', 'b']);
    const moved = s.getState().hist.present.annotations.map((a) => ({ ...a, x: (a as { x: number }).x + 50 }) as Annotation);
    s.actions.commitGroup(moved);
    expect(s.getState().hist.present.annotations.map((a) => (a as { x: number }).x)).toEqual([50, 150]);
    s.actions.undo();
    expect(s.getState().hist.present.annotations.map((a) => (a as { x: number }).x)).toEqual([0, 100]);
  });

  test('z-order keeps the selection together and in order', () => {
    const s = make([rect('a', 0, 0), rect('b', 10, 0), rect('c', 20, 0), rect('d', 30, 0)]);
    s.actions.selectMany(['a', 'c']);
    s.actions.zOrder('front');
    expect(ids(s)).toEqual(['b', 'd', 'a', 'c']);
    s.actions.zOrder('back');
    expect(ids(s)).toEqual(['a', 'c', 'b', 'd']);
    s.actions.zOrder('forward');
    expect(ids(s)).toEqual(['b', 'a', 'c', 'd']);
    s.actions.zOrder('backward');
    expect(ids(s)).toEqual(['a', 'c', 'b', 'd']);
  });
});

describe('copy / paste', () => {
  test('duplicate selection: fresh ids, offset, copies become the selection, steps renumber', () => {
    const s = make([rect('a', 0, 0), step('s1', 1, 100), step('s2', 2, 150)]);
    s.actions.selectMany(['a', 's1']);
    s.actions.duplicateSelected();
    const list = s.getState().hist.present.annotations;
    expect(list).toHaveLength(5);
    const copies = list.slice(3);
    expect(new Set(list.map((a) => a.id)).size).toBe(5);
    expect(copies[0]).toMatchObject({ type: 'rect', x: 10 * s.getState().k, y: 10 * s.getState().k });
    expect(copies[1]).toMatchObject({ type: 'step', n: 3 });
    expect(selectionIds(s.getState()).sort()).toEqual(copies.map((c) => c.id).sort());
  });

  test('paste works across different annotators and cascades the offset', () => {
    const one = make([rect('a', 0, 0), rect('b', 100, 0)]);
    one.actions.selectMany(['a', 'b']);
    expect(one.actions.copySelected()).toBe(2);
    const two = make([rect('z', 500, 500)], 400, 300);
    expect(two.actions.paste()).toBe(2);
    expect(two.actions.paste()).toBe(2);
    const list = two.getState().hist.present.annotations as Extract<Annotation, { type: 'rect' }>[];
    expect(list).toHaveLength(5);
    expect(new Set(list.map((a) => a.id)).size).toBe(5);
    expect(list[3]!.x).toBeGreaterThan(list[1]!.x);
    // Original left untouched.
    expect(one.getState().hist.present.annotations).toHaveLength(2);
    two.actions.undo();
    expect(two.getState().hist.present.annotations).toHaveLength(3);
  });

  test('pasted objects are pulled back inside a smaller image', () => {
    const one = make([rect('a', 700, 500)]);
    one.actions.select('a');
    one.actions.copySelected();
    const small = make([], 200, 150);
    small.actions.paste();
    const a = small.getState().hist.present.annotations[0] as Extract<Annotation, { type: 'rect' }>;
    expect(a.x).toBeLessThanOrEqual(200);
    expect(a.y).toBeLessThanOrEqual(150);
  });

  test('cut removes and can be pasted back; nothing selected copies nothing', () => {
    const s = make([rect('a', 0, 0), rect('b', 100, 0)]);
    expect(s.actions.copySelected()).toBe(0);
    s.actions.select('a');
    expect(s.actions.cutSelected()).toBe(1);
    expect(ids(s)).toEqual(['b']);
    s.actions.paste();
    expect(ids(s)).toHaveLength(2);
  });
});
