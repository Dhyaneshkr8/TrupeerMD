import { create } from 'zustand';

import { closeTab, moveTab, openTab } from './tabLogic.ts';

const KEY = 'truppermd.tabs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function load(): { ids: string[]; active: string | null } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { ids?: unknown; active?: unknown } | null;
    const ids = Array.isArray(v?.ids)
      ? [...new Set((v!.ids as unknown[]).filter((x): x is string => typeof x === 'string' && UUID.test(x)))]
      : [];
    const active = typeof v?.active === 'string' && ids.includes(v.active) ? v.active : null;
    return { ids, active };
  } catch {
    return { ids: [], active: null };
  }
}

interface TabsState {
  ids: string[];
  active: string | null;
  /** Scroll offset of each tab's document (memory only). */
  scroll: Record<string, number>;
  activate(id: string): void;
  close(id: string): string | null;
  closeOthers(id: string): void;
  move(id: string, toIndex: number): void;
  forget(ids: string[]): void;
  saveScroll(id: string, top: number): void;
}

export const useTabs = create<TabsState>((set, get) => {
  const persist = () => {
    try {
      const { ids, active } = get();
      localStorage.setItem(KEY, JSON.stringify({ ids, active }));
    } catch {
      /* storage unavailable: tabs just don't persist */
    }
  };
  const update = (patch: Partial<TabsState>) => {
    set(patch);
    persist();
  };
  return {
    ...load(),
    scroll: {},
    activate: (id) => {
      const { ids, active } = get();
      if (ids.includes(id) && active === id) return;
      update({ ids: openTab(ids, id, active), active: id });
    },
    close: (id) => {
      const { ids, active } = get();
      const r = closeTab(ids, id, active);
      update({ ids: r.ids, active: r.next });
      return r.next;
    },
    closeOthers: (id) => update({ ids: [id], active: id }),
    move: (id, to) => {
      const next = moveTab(get().ids, id, to);
      if (next !== get().ids) update({ ids: next });
    },
    forget: (gone) => {
      const { ids, active } = get();
      const rest = ids.filter((x) => !gone.includes(x));
      if (rest.length === ids.length) return;
      update({ ids: rest, active: active && rest.includes(active) ? active : null });
    },
    saveScroll: (id, top) => set((s) => ({ scroll: { ...s.scroll, [id]: top } })),
  };
});
