import type { Annotation, Crop, ImageEdits } from '@truppermd/shared';
import { stableStringify } from './hash.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const isSegment = (a: Annotation): a is Extract<Annotation, { type: 'line' | 'arrow' }> =>
  a.type === 'line' || a.type === 'arrow';

/** Axis-aligned bounds of an annotation (original px). */
export function bounds(a: Annotation): Box {
  if (isSegment(a)) {
    const x = Math.min(a.x1, a.x2);
    const y = Math.min(a.y1, a.y2);
    return { x, y, w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) };
  }
  if (a.type === 'step') {
    const r = a.size / 2;
    return { x: a.x - r, y: a.y - r, w: a.size, h: a.size };
  }
  return { x: a.x, y: a.y, w: a.w, h: a.h };
}

export function translate<T extends Annotation>(a: T, dx: number, dy: number): T {
  if (isSegment(a)) {
    return { ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy };
  }
  return { ...a, x: a.x + dx, y: a.y + dy };
}

/** Normalise a box drawn in any direction into positive width/height. */
export function boxFromPoints(x1: number, y1: number, x2: number, y2: number): Box {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Hit test in original px; `tolerance` is how forgiving outlines are (also original px). */
export function hitTest(a: Annotation, px: number, py: number, tolerance: number): boolean {
  switch (a.type) {
    case 'line':
    case 'arrow':
      return distToSegment(px, py, a.x1, a.y1, a.x2, a.y2) <= tolerance + a.strokeWidth / 2;
    case 'step':
      return Math.hypot(px - a.x, py - a.y) <= a.size / 2 + tolerance;
    case 'text':
    case 'redact':
      return px >= a.x - tolerance && px <= a.x + a.w + tolerance && py >= a.y - tolerance && py <= a.y + a.h + tolerance;
    case 'rect': {
      const inside = px >= a.x && px <= a.x + a.w && py >= a.y && py <= a.y + a.h;
      if (a.fill) return inside;
      const t = tolerance + a.strokeWidth / 2;
      const nearX = px >= a.x - t && px <= a.x + a.w + t;
      const nearY = py >= a.y - t && py <= a.y + a.h + t;
      return (
        (nearY && (Math.abs(px - a.x) <= t || Math.abs(px - (a.x + a.w)) <= t)) ||
        (nearX && (Math.abs(py - a.y) <= t || Math.abs(py - (a.y + a.h)) <= t))
      );
    }
    case 'ellipse': {
      const rx = a.w / 2;
      const ry = a.h / 2;
      if (rx <= 0 || ry <= 0) return false;
      const nx = (px - (a.x + rx)) / rx;
      const ny = (py - (a.y + ry)) / ry;
      const d = Math.hypot(nx, ny);
      if (a.fill) return d <= 1;
      // First-order distance to the outline in pixels: (d - 1) divided by the gradient of d, so the
      // tolerance band has the same pixel width everywhere (a flat /min(rx, ry) is too generous along the long axis).
      if (d === 0) return Math.min(rx, ry) <= tolerance + a.strokeWidth / 2;
      const grad = Math.hypot(nx / rx, ny / ry) / d;
      return Math.abs(d - 1) / grad <= tolerance + a.strokeWidth / 2;
    }
  }
}

/** Topmost annotation under a point. */
export function topmostAt(annotations: readonly Annotation[], px: number, py: number, tolerance: number) {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const a = annotations[i]!;
    if (hitTest(a, px, py, tolerance)) return a;
  }
  return null;
}

/** Does an annotation intersect the visible (crop) rectangle at all? */
export function intersects(a: Annotation, v: Box): boolean {
  const b = bounds(a);
  const pad = 'strokeWidth' in a ? a.strokeWidth : 0;
  return b.x - pad < v.x + v.w && b.x + b.w + pad > v.x && b.y - pad < v.y + v.h && b.y + b.h + pad > v.y;
}

/** Parts of the edits that change the base raster (crop + redactions). Used as a cache key. */
export function rasterKey(edits: ImageEdits): string {
  return stableStringify({
    crop: edits.crop,
    redactions: edits.annotations.filter((a) => a.type === 'redact'),
  });
}

function cropEquals(a: Crop | null, b: Crop | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** Human summary of how edits changed — used by version history badges. */
export function describeEditsChange(before: ImageEdits | undefined, after: ImageEdits | undefined): string[] {
  const out: string[] = [];
  const b = before?.annotations ?? [];
  const a = after?.annotations ?? [];
  const bIds = new Map(b.map((x) => [x.id, stableStringify(x)]));
  const aIds = new Map(a.map((x) => [x.id, stableStringify(x)]));
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const [id, v] of aIds) {
    if (!bIds.has(id)) added++;
    else if (bIds.get(id) !== v) changed++;
  }
  for (const id of bIds.keys()) if (!aIds.has(id)) removed++;
  if (added) out.push(`+${added} annotation${added > 1 ? 's' : ''}`);
  if (removed) out.push(`−${removed} annotation${removed > 1 ? 's' : ''}`);
  if (changed) out.push(`${changed} edited`);
  if (!cropEquals(before?.crop ?? null, after?.crop ?? null)) {
    out.push(after?.crop ? (before?.crop ? 'crop adjusted' : 'cropped') : 'crop reset');
  }
  if ((before?.displayWidth ?? 1) !== (after?.displayWidth ?? 1)) out.push('resized');
  return out;
}
