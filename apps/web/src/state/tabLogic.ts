/** Pure tab-list operations (no browser APIs, unit-tested). */
export function openTab(ids: string[], id: string, afterId: string | null): string[] {
  if (ids.includes(id)) return ids;
  const at = afterId ? ids.indexOf(afterId) : -1;
  return at === -1 ? [...ids, id] : [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)];
}

/** Closing the active tab activates its right neighbour, else the left one, else nothing. */
export function closeTab(ids: string[], id: string, active: string | null): { ids: string[]; next: string | null } {
  const at = ids.indexOf(id);
  if (at === -1) return { ids, next: active };
  const rest = ids.filter((x) => x !== id);
  if (id !== active) return { ids: rest, next: active };
  return { ids: rest, next: ids[at + 1] ?? ids[at - 1] ?? null };
}

/** Move `id` so it ends up at index `to` of the resulting list (clamped). */
export function moveTab(ids: string[], id: string, to: number): string[] {
  const from = ids.indexOf(id);
  if (from === -1) return ids;
  const target = Math.max(0, Math.min(ids.length - 1, to));
  if (from === target) return ids;
  const rest = ids.filter((x) => x !== id);
  return [...rest.slice(0, target), id, ...rest.slice(target)];
}

/** Where a tab dragged over `hover` lands: before or after it depending on the pointer side. */
export function dropIndex(ids: string[], dragged: string, hover: string, after: boolean): number {
  const without = ids.filter((x) => x !== dragged);
  const at = without.indexOf(hover);
  if (at === -1) return ids.indexOf(dragged);
  return at + (after ? 1 : 0);
}

/** Next/previous tab with wraparound (null when there is nothing to move to). */
export function neighbourTab(ids: string[], active: string | null, delta: 1 | -1): string | null {
  if (ids.length < 2) return null;
  const at = active ? ids.indexOf(active) : -1;
  if (at === -1) return ids[delta === 1 ? 0 : ids.length - 1]!;
  return ids[(at + delta + ids.length) % ids.length]!;
}

/** ⌥1–⌥8 jump to that tab, ⌥9 to the last one (browser convention). */
export function tabByNumber(ids: string[], n: number): string | null {
  if (n < 1 || n > 9 || !ids.length) return null;
  return n === 9 ? ids[ids.length - 1]! : (ids[n - 1] ?? null);
}
