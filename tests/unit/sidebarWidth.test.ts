import { describe, expect, it } from 'vitest';
import { clampSidebarWidth, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from '../../apps/web/src/state/sidebarWidth.ts';

describe('clampSidebarWidth', () => {
  it('keeps values inside [min, max] and rounds', () => {
    expect(clampSidebarWidth(10)).toBe(SIDEBAR_MIN);
    expect(clampSidebarWidth(9999)).toBe(SIDEBAR_MAX);
    expect(clampSidebarWidth(300.6)).toBe(301);
  });
  it('falls back to the default for non-numbers', () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_DEFAULT);
  });
  it('leaves room for the editor on narrow windows', () => {
    expect(clampSidebarWidth(500, 800)).toBe(440);
    expect(clampSidebarWidth(500, 500)).toBe(SIDEBAR_MIN);
  });
});
