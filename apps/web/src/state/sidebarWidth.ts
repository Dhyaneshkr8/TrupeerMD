export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 520;
export const SIDEBAR_DEFAULT = 264;
const KEY = 'truppermd.sidebar.width';

/** Keeps the width in a usable range and leaves room for the editor on small windows. */
export function clampSidebarWidth(w: number, viewport = Number.POSITIVE_INFINITY): number {
  if (!Number.isFinite(w)) return SIDEBAR_DEFAULT;
  const max = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, viewport - 360));
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN, w)));
}

export function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(KEY);
    return raw === null ? SIDEBAR_DEFAULT : clampSidebarWidth(Number(raw));
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

export function saveSidebarWidth(w: number): void {
  try {
    localStorage.setItem(KEY, String(w));
  } catch {
    /* storage unavailable: the width just won't persist */
  }
}
