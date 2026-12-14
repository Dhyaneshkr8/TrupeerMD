import type { Node as PMNode, Schema } from '@milkdown/kit/prose/model';
import { Step } from '@milkdown/kit/prose/transform';
import { useTabs } from '../state/tabs.ts';

/**
 * Undo history is kept per open tab: when a document's editor is torn down (tab switch) its
 * ProseMirror history is parked here and put back when the same, unchanged document returns.
 */
export interface SavedHistory {
  /** The document the history applies to; it is only restored onto an identical document. */
  doc: PMNode;
  state: unknown;
}

const parked = new Map<string, SavedHistory>();

export const parkHistory = (docId: string, h: SavedHistory) => {
  // A closed tab has no undo history to keep.
  if (useTabs.getState().ids.includes(docId)) parked.set(docId, h);
};

export function takeHistory(docId: string): SavedHistory | null {
  const h = parked.get(docId) ?? null;
  parked.delete(docId);
  return h;
}

// Closing a tab (even a background one) drops its parked history.
useTabs.subscribe((s) => {
  for (const id of [...parked.keys()]) if (!s.ids.includes(id)) parked.delete(id);
});

/** Same document? (Every editor builds its own schema, so node identity can't be compared.) */
export const sameDoc = (a: PMNode, b: PMNode) => JSON.stringify(a.toJSON()) === JSON.stringify(b.toJSON());

interface Item {
  step?: Step;
}
interface Branch {
  items: { forEach(f: (it: Item) => void): void; constructor: { from(list: Item[]): unknown } };
}

/**
 * Each editor instance has its own ProseMirror schema, and history steps carry nodes of the
 * schema they were made in. Re-create every step in the new schema (via its JSON form) and
 * rebuild the two branches around the clones. Works on prosemirror-history's plain data
 * (Branch → items → Item{map, step, selection, mirrorOffset}) without needing its private classes.
 */
export function rehydrateHistory(state: unknown, schema: Schema): unknown {
  const clone = <T extends object>(o: T): T => Object.assign(Object.create(Object.getPrototypeOf(o) as object) as T, o);
  const rebuild = (branch: Branch) => {
    const items: Item[] = [];
    branch.items.forEach((it) => {
      const c = clone(it);
      if (it.step) c.step = Step.fromJSON(schema, it.step.toJSON());
      items.push(c);
    });
    const b = clone(branch);
    b.items = branch.items.constructor.from(items) as Branch['items'];
    return b;
  };
  const h = state as { done: Branch; undone: Branch };
  const out = clone(h);
  out.done = rebuild(h.done);
  out.undone = rebuild(h.undone);
  return out;
}
