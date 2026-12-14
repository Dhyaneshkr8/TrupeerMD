import type { PageSize } from './api.ts';

/**
 * Print geometry. Shared by the HTML builder (which sizes figures at build time)
 * and the PDF lint tests (which assert the result).
 */
const PX_PER_MM = 96 / 25.4;

const PAGE_MM: Record<PageSize, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  Letter: { w: 215.9, h: 279.4 },
};

/** Page margins. Bottom is larger: it hosts the @page footer (title + page counter). */
export const PAGE_MARGIN_MM = { top: 18, bottom: 22, left: 18, right: 18 } as const;

export function contentBoxPx(pageSize: PageSize): { w: number; h: number } {
  const p = PAGE_MM[pageSize];
  return {
    w: (p.w - PAGE_MARGIN_MM.left - PAGE_MARGIN_MM.right) * PX_PER_MM,
    h: (p.h - PAGE_MARGIN_MM.top - PAGE_MARGIN_MM.bottom) * PX_PER_MM,
  };
}

/**
 * Space reserved on a page next to the tallest possible figure so that a heading
 * (kept-with-next) plus the figure's own margins still fit on one page.
 */
export const FIGURE_RESERVED_PX = 34 * PX_PER_MM;

/** Effective resolution targeted for rasters embedded in the PDF. */
export const PRINT_DPI = 300;

export interface FigureBox {
  /** CSS px */
  width: number;
  height: number;
}

/**
 * Size a figure for print: fit the content width, never upscale beyond 1 image px per
 * CSS px, and cap height so the figure (plus a heading) always fits on one page.
 * This is the "scale tall screenshots to one page" rule (never split).
 */
export function printFigureBox(visibleW: number, visibleH: number, pageSize: PageSize, widthFraction = 1): FigureBox {
  const box = contentBoxPx(pageSize);
  if (!(visibleW > 0 && visibleH > 0)) return { width: 0, height: 0 };
  const maxH = box.h - FIGURE_RESERVED_PX;
  const fraction = Number.isFinite(widthFraction) ? Math.max(0.01, Math.min(1, widthFraction)) : 1;
  let width = Math.min(box.w * fraction, visibleW);
  let height = (width * visibleH) / visibleW;
  if (height > maxH) {
    height = maxH;
    width = (height * visibleW) / visibleH;
  }
  return { width: round2(width), height: round2(height) };
}

/** Pixel width of the raster to embed for a figure rendered at `cssWidth`. */
export function printRasterWidth(cssWidth: number, visibleW: number): number {
  const target = Math.ceil((cssWidth / 96) * PRINT_DPI);
  return Math.min(visibleW, target);
}

/** Display raster widths are bucketed so caches stay bounded. */
export const DISPLAY_WIDTH_BUCKETS = [640, 960, 1280, 1920, 2560, 3840] as const;

export function bucketWidth(requested: number | undefined, visibleW: number): number {
  if (!requested || requested >= visibleW) return visibleW;
  const b = DISPLAY_WIDTH_BUCKETS.find((w) => w >= requested) ?? visibleW;
  return Math.min(b, visibleW);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
