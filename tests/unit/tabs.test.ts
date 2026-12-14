import { describe, expect, test } from 'vitest';
import { closeTab, openTab } from '../../apps/web/src/state/tabLogic.ts';
import { DEFAULT_THEME, isThemePref, parseTheme } from '../../apps/web/src/state/themeLogic.ts';

test('openTab inserts after the active tab, never twice', () => {
  expect(openTab(['a', 'b'], 'c', 'a')).toEqual(['a', 'c', 'b']);
  expect(openTab(['a', 'b'], 'c', null)).toEqual(['a', 'b', 'c']);
  expect(openTab(['a', 'b'], 'c', 'zzz')).toEqual(['a', 'b', 'c']);
  expect(openTab(['a', 'b'], 'b', 'a')).toEqual(['a', 'b']);
});

test('closeTab activates the right neighbour, else the left, else nothing', () => {
  expect(closeTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ ids: ['a', 'c'], next: 'c' });
  expect(closeTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ ids: ['a', 'b'], next: 'b' });
  expect(closeTab(['a'], 'a', 'a')).toEqual({ ids: [], next: null });
  expect(closeTab(['a', 'b', 'c'], 'a', 'c')).toEqual({ ids: ['b', 'c'], next: 'c' }); // closing a background tab keeps the active one
  expect(closeTab(['a', 'b'], 'x', 'a')).toEqual({ ids: ['a', 'b'], next: 'a' });
});

test('theme: light by default, dark only when explicitly chosen, never from the OS', () => {
  expect(DEFAULT_THEME).toBe('light');
  expect(parseTheme(null)).toBe('light');
  expect(parseTheme('system')).toBe('light'); // value stored by older versions
  expect(parseTheme('sepia')).toBe('light');
  expect(parseTheme('light')).toBe('light');
  expect(parseTheme('dark')).toBe('dark');
  expect(isThemePref('dark') && isThemePref('light')).toBe(true);
  expect(isThemePref('system') || isThemePref('sepia') || isThemePref(null)).toBe(false);
});

describe('reorder and keyboard navigation', () => {
  test('moveTab moves to an index, clamps, and is a no-op for unknown ids', async () => {
    const { moveTab } = await import('../../apps/web/src/state/tabLogic.ts');
    expect(moveTab(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveTab(['a', 'b', 'c', 'd'], 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveTab(['a', 'b', 'c'], 'b', 99)).toEqual(['a', 'c', 'b']);
    const same = ['a', 'b'];
    expect(moveTab(same, 'a', 0)).toBe(same);
    expect(moveTab(same, 'zz', 1)).toBe(same);
  });

  test('dropIndex puts a dragged tab before/after the hovered one', async () => {
    const { dropIndex, moveTab } = await import('../../apps/web/src/state/tabLogic.ts');
    const ids = ['a', 'b', 'c', 'd'];
    // drag a over c, right half → after c
    expect(moveTab(ids, 'a', dropIndex(ids, 'a', 'c', true))).toEqual(['b', 'c', 'a', 'd']);
    // drag d over b, left half → before b
    expect(moveTab(ids, 'd', dropIndex(ids, 'd', 'b', false))).toEqual(['a', 'd', 'b', 'c']);
    // hovering itself changes nothing
    expect(moveTab(ids, 'b', dropIndex(ids, 'b', 'b', true))).toEqual(ids);
  });

  test('neighbourTab wraps; tabByNumber follows the browser convention', async () => {
    const { neighbourTab, tabByNumber } = await import('../../apps/web/src/state/tabLogic.ts');
    const ids = ['a', 'b', 'c'];
    expect(neighbourTab(ids, 'c', 1)).toBe('a');
    expect(neighbourTab(ids, 'a', -1)).toBe('c');
    expect(neighbourTab(ids, null, 1)).toBe('a');
    expect(neighbourTab(['a'], 'a', 1)).toBeNull();
    expect(tabByNumber(ids, 2)).toBe('b');
    expect(tabByNumber(ids, 9)).toBe('c');
    expect(tabByNumber(ids, 5)).toBeNull();
    expect(tabByNumber([], 1)).toBeNull();
  });
});
