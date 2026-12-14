import { TEXT_LAYOUT, textLines, textPadding } from '@truppermd/annotations';
import type { TextAnnotation } from '@truppermd/shared';

let ctx: CanvasRenderingContext2D | null = null;

/**
 * Measure a text annotation's box exactly as overlay.ts lays it out: explicit lines, Inter at
 * TEXT_LAYOUT.fontWeight, lineHeight 1.25, padding for box/pill. Uses the same bundled Inter
 * FontFace the editor and the PDF renderer load, so the stored w/h matches the rendered glyphs.
 */
export function measureText(a: Pick<TextAnnotation, 'text' | 'fontSize' | 'style'>): { w: number; h: number } {
  if (!ctx) ctx = document.createElement('canvas').getContext('2d');
  const lines = textLines(a.text);
  let maxW = 0;
  if (ctx) {
    ctx.font = `${TEXT_LAYOUT.fontWeight} ${a.fontSize}px Inter`;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l.length ? l : ' ').width);
  } else {
    maxW = Math.max(...lines.map((l) => l.length)) * a.fontSize * 0.6;
  }
  const pad = textPadding(a);
  return {
    w: Math.ceil((maxW + pad * 2) * 100) / 100,
    h: Math.ceil((lines.length * a.fontSize * TEXT_LAYOUT.lineHeight + pad * 2) * 100) / 100,
  };
}

/** Resolve once the bundled Inter weight used by annotations is ready for canvas measurement. */
export function fontsReady(): Promise<unknown> {
  if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise((r) => (timer = setTimeout(r, 1500)));
  return Promise.race([document.fonts.load(`${TEXT_LAYOUT.fontWeight} 24px Inter`), timeout])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}
