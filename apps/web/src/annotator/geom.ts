import type { Box } from '@truppermd/annotations';
import type { Annotation } from '@truppermd/shared';

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export const HANDLE_CURSOR: Record<Handle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

export interface Pt {
  x: number;
  y: number;
}

export function handlePoint(b: Box, h: Handle): Pt {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const x = h.includes('w') ? b.x : h.includes('e') ? b.x + b.w : cx;
  const y = h.includes('n') ? b.y : h.includes('s') ? b.y + b.h : cy;
  return { x, y };
}

/** Corners first, so on a tiny box the corner (not an overlapping edge handle) is reachable. */
const HIT_ORDER: Handle[] = ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];

/** The handle under `p` (nearest wins; corners win ties), or null. */
export function handleAt(b: Box, p: Pt, tol: number): Handle | null {
  let best: Handle | null = null;
  let bestD = Infinity;
  for (const h of HIT_ORDER) {
    const q = handlePoint(b, h);
    const d = Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y));
    if (d <= tol && d < bestD) {
      best = h;
      bestD = d;
    }
  }
  return best;
}

/** Shift-constrained drag vector for box drawing: square with the drag's signs. */
export function squareFrom(start: Pt, p: Pt): Pt {
  const dx = p.x - start.x;
  const dy = p.y - start.y;
  const s = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: start.x + Math.sign(dx || 1) * s, y: start.y + Math.sign(dy || 1) * s };
}

/** Snap the segment start→p to the nearest 45° keeping its length. */
export function snap45(start: Pt, p: Pt): Pt {
  const dx = p.x - start.x;
  const dy = p.y - start.y;
  const len = Math.hypot(dx, dy);
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: start.x + Math.cos(ang) * len, y: start.y + Math.sin(ang) * len };
}

/**
 * Resize a box by dragging one of its 8 handles to `p`. The opposite edge(s) stay fixed. With a
 * `ratio` (w/h), corner drags keep that aspect and edge drags grow the other axis around the centre.
 */
export function resizeBox(b: Box, h: Handle, p: Pt, ratio: number | null): Box {
  let x1 = b.x;
  let y1 = b.y;
  let x2 = b.x + b.w;
  let y2 = b.y + b.h;
  if (h.includes('w')) x1 = p.x;
  if (h.includes('e')) x2 = p.x;
  if (h.includes('n')) y1 = p.y;
  if (h.includes('s')) y2 = p.y;
  if (ratio && ratio > 0) {
    const corner = h.length === 2;
    if (corner) {
      // Anchor is the opposite corner; pick the dominant axis and derive the other.
      const ax = h.includes('w') ? b.x + b.w : b.x;
      const ay = h.includes('n') ? b.y + b.h : b.y;
      let w = Math.abs(p.x - ax);
      let hh = Math.abs(p.y - ay);
      if (w / ratio > hh) hh = w / ratio;
      else w = hh * ratio;
      const sx = h.includes('w') ? (p.x <= ax ? -1 : 1) : p.x >= ax ? 1 : -1;
      const sy = h.includes('n') ? (p.y <= ay ? -1 : 1) : p.y >= ay ? 1 : -1;
      x1 = ax;
      y1 = ay;
      x2 = ax + sx * w;
      y2 = ay + sy * hh;
    } else if (h === 'e' || h === 'w') {
      const w = Math.abs(x2 - x1);
      const cy = b.y + b.h / 2;
      y1 = cy - w / ratio / 2;
      y2 = cy + w / ratio / 2;
    } else {
      const hh = Math.abs(y2 - y1);
      const cx = b.x + b.w / 2;
      x1 = cx - (hh * ratio) / 2;
      x2 = cx + (hh * ratio) / 2;
    }
  }
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** Keep a resized box at least `min` px per side; the edge opposite the dragged handle stays put. */
export function enforceMin(b: Box, orig: Box, h: Handle, min: number): Box {
  let { x, y, w, hh } = { x: b.x, y: b.y, w: b.w, hh: b.h };
  if (w < min) {
    w = min;
    x = h.includes('w') ? orig.x + orig.w - min : h.includes('e') ? orig.x : orig.x + (orig.w - min) / 2;
  }
  if (hh < min) {
    hh = min;
    y = h.includes('n') ? orig.y + orig.h - min : h.includes('s') ? orig.y : orig.y + (orig.h - min) / 2;
  }
  return { x, y, w, h: hh };
}

/**
 * Aspect-locked resize that never leaves the image: when the locked box would overflow, the whole
 * box is scaled back toward its fixed anchor (so the ratio survives) instead of being clipped.
 */
export function resizeBoxFit(b: Box, h: Handle, p: Pt, ratio: number, imgW: number, imgH: number): Box {
  const r = resizeBox(b, h, p, ratio);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const ax = h.includes('w') ? b.x + b.w : h.includes('e') ? b.x : cx;
  const ay = h.includes('n') ? b.y + b.h : h.includes('s') ? b.y : cy;
  const x2 = r.x + r.w;
  const y2 = r.y + r.h;
  let f = 1;
  const limit = (edge: number, anchor: number, lo: number, hi: number) => {
    if (edge < lo && anchor - edge > 0) f = Math.min(f, (anchor - lo) / (anchor - edge));
    if (edge > hi && edge - anchor > 0) f = Math.min(f, (hi - anchor) / (edge - anchor));
  };
  limit(r.x, ax, 0, imgW);
  limit(x2, ax, 0, imgW);
  limit(r.y, ay, 0, imgH);
  limit(y2, ay, 0, imgH);
  f = Math.max(0, f);
  if (f >= 1) return r;
  return { x: ax + (r.x - ax) * f, y: ay + (r.y - ay) * f, w: r.w * f, h: r.h * f };
}

/** Clamp a box inside the image, preserving size where possible (for moving). */
export function clampMove(b: Box, imgW: number, imgH: number): Box {
  const w = Math.min(b.w, imgW);
  const h = Math.min(b.h, imgH);
  return { x: Math.max(0, Math.min(b.x, imgW - w)), y: Math.max(0, Math.min(b.y, imgH - h)), w, h };
}

/** Clamp a box to the image by intersection, snapping edges within `snap` px to the image edges. */
export function clampBox(b: Box, imgW: number, imgH: number, snap = 0): Box {
  let x1 = Math.max(0, b.x);
  let y1 = Math.max(0, b.y);
  let x2 = Math.min(imgW, b.x + b.w);
  let y2 = Math.min(imgH, b.y + b.h);
  if (snap > 0) {
    if (x1 < snap) x1 = 0;
    if (y1 < snap) y1 = 0;
    if (imgW - x2 < snap) x2 = imgW;
    if (imgH - y2 < snap) y2 = imgH;
  }
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
}

/** Largest box of the given ratio centred inside `b`. */
export function fitRatio(b: Box, ratio: number): Box {
  let w = b.w;
  let h = w / ratio;
  if (h > b.h) {
    h = b.h;
    w = h * ratio;
  }
  return { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h };
}

/** Apply a box to box-shaped annotations. */
export function withBox<T extends Annotation>(a: T, b: Box): T {
  if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'redact') {
    return { ...a, x: b.x, y: b.y, w: b.w, h: b.h };
  }
  return a;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Round all geometry to 0.01 px so stored JSON stays compact and stable. */
export function tidy<T extends Annotation>(a: T): T {
  const o: Record<string, unknown> = { ...a };
  for (const k of ['x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2', 'strokeWidth', 'fontSize', 'size'] as const) {
    if (typeof o[k] === 'number') o[k] = round2(o[k] as number);
  }
  return o as T;
}
