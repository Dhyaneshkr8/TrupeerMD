import type { ImageEdits } from '@truppermd/shared';

/**
 * Session undo history over immutable ImageEdits snapshots (Snagit model):
 * one step per completed gesture, capped, with optional coalescing of rapid same-key commits
 * (arrow-key nudges, repeated drags of one object, slider-like changes).
 */
export interface History {
  past: ImageEdits[];
  present: ImageEdits;
  future: ImageEdits[];
  /** Key + time of the last commit, for coalescing. */
  last: { key: string; at: number } | null;
}

const HISTORY_CAP = 100;
export const COALESCE_MS = 1000;

export function createHistory(present: ImageEdits): History {
  return { past: [], present, future: [], last: null };
}

export function commit(h: History, next: ImageEdits, key?: string, now = Date.now()): History {
  if (next === h.present) return h;
  if (key && h.last && h.last.key === key && now - h.last.at < COALESCE_MS && h.past.length) {
    return { past: h.past, present: next, future: [], last: { key, at: now } };
  }
  const past = [...h.past, h.present];
  if (past.length > HISTORY_CAP) past.splice(0, past.length - HISTORY_CAP);
  return { past, present: next, future: [], last: key ? { key, at: now } : null };
}

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], last: null };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1), last: null };
}
