import type { Annotation, ArrowAnnotation, ImageEdits, LineAnnotation, TextAnnotation } from '@truppermd/shared';
import { visibleRect } from '@truppermd/shared';

/**
 * One overlay renderer for every surface.
 *
 * `overlayElements()` produces a tiny, framework-free element tree. The editor maps it to
 * React elements, the print pipeline serialises it to an SVG string. Because both consume the
 * identical tree inside an SVG whose viewBox is the crop rectangle in original-image pixels,
 * an annotation lands on exactly the same pixel everywhere.
 */
export interface El {
  tag: 'g' | 'rect' | 'ellipse' | 'circle' | 'path' | 'polygon' | 'text' | 'tspan';
  attrs: Record<string, string | number>;
  children?: El[];
  text?: string;
}

export const OVERLAY_FONT_FAMILY = "Inter, 'Inter Variable', system-ui, sans-serif";

/** Text layout constants shared by the measurer (editor) and the renderer. */
export const TEXT_LAYOUT = {
  lineHeight: 1.25,
  /** × fontSize, applied for box / pill styles. */
  padding: 0.35,
  /** × fontSize: Inter's ascender, so the first baseline sits inside the box. */
  ascent: 0.96,
  fontWeight: 600,
} as const;

export function textPadding(a: Pick<TextAnnotation, 'fontSize' | 'style'>): number {
  return a.style === 'box' || a.style === 'pill' ? a.fontSize * TEXT_LAYOUT.padding : 0;
}

/** C0 controls (except \n) are invalid in XML and never meaningful in a label; CR/CRLF become \n. */
const CONTROL_CHARS = /[\u0000-\u0009\u000b-\u001f\u007f]/g;

export function textLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').split('\n');
  return lines.length ? lines : [''];
}

/** Pick black or white for legibility against a hex colour. */
export function contrastInk(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#1C1A16' : '#FFFFFF';
}

function headPoints(tipX: number, tipY: number, ux: number, uy: number, head: number) {
  const halfW = head * 0.55;
  const bx = tipX - ux * head;
  const by = tipY - uy * head;
  return [
    [tipX, tipY],
    [bx - uy * halfW, by + ux * halfW],
    [bx + uy * halfW, by - ux * halfW],
  ] as [number, number][];
}

function arrowGeometry(a: ArrowAnnotation | LineAnnotation) {
  const dx = a.x2 - a.x1;
  const dy = a.y2 - a.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const isArrow = a.type === 'arrow';
  const both = isArrow && a.head === 'both';
  const head = isArrow ? Math.min(len * (both ? 0.4 : 0.6), Math.max(a.strokeWidth * 4.5, 14)) : 0;
  // Shaft stops inside the head(s) so the round cap never pokes through the tip.
  const sx1 = both ? a.x1 + ux * head * 0.6 : a.x1;
  const sy1 = both ? a.y1 + uy * head * 0.6 : a.y1;
  const sx2 = isArrow ? a.x2 - ux * head * 0.6 : a.x2;
  const sy2 = isArrow ? a.y2 - uy * head * 0.6 : a.y2;
  const heads: [number, number][][] = [];
  if (isArrow) heads.push(headPoints(a.x2, a.y2, ux, uy, head));
  if (both) heads.push(headPoints(a.x1, a.y1, -ux, -uy, head));
  return { shaft: { x1: sx1, y1: sy1, x2: sx2, y2: sy2 }, heads };
}

const r = (n: number) => Math.round(n * 100) / 100;

function textElement(a: TextAnnotation): El {
  const pad = textPadding(a);
  const lh = a.fontSize * TEXT_LAYOUT.lineHeight;
  const lines = textLines(a.text);
  const children: El[] = [];
  const bg = a.background ?? '#FFFFFF';
  if (a.style === 'box' || a.style === 'pill') {
    children.push({
      tag: 'rect',
      attrs: {
        x: r(a.x),
        y: r(a.y),
        width: r(a.w),
        height: r(a.h),
        rx: r(a.style === 'pill' ? Math.min(a.h / 2, a.fontSize) : a.fontSize * 0.18),
        fill: bg,
      },
    });
  }
  const textAttrs: Record<string, string | number> = {
    x: r(a.x + pad),
    y: r(a.y + pad + a.fontSize * TEXT_LAYOUT.ascent),
    fill: a.color,
    'font-family': OVERLAY_FONT_FAMILY,
    'font-size': r(a.fontSize),
    'font-weight': TEXT_LAYOUT.fontWeight,
    // Chromium ignores xml:space in HTML-embedded SVG; white-space keeps runs of spaces in both.
    style: 'white-space:pre',
    'xml:space': 'preserve',
  };
  if (a.style === 'outline') {
    Object.assign(textAttrs, {
      stroke: contrastInk(a.color),
      'stroke-width': r(Math.max(1.5, a.fontSize * 0.14)),
      'stroke-linejoin': 'round',
      'paint-order': 'stroke',
    });
  }
  children.push({
    tag: 'text',
    attrs: textAttrs,
    children: lines.map((line, i) => ({
      tag: 'tspan',
      attrs: { x: r(a.x + pad), dy: i === 0 ? 0 : r(lh) },
      text: line.length ? line : ' ',
    })),
  });
  return { tag: 'g', attrs: {}, children };
}

export function annotationElement(a: Annotation): El | null {
  switch (a.type) {
    case 'rect':
      return {
        tag: 'rect',
        attrs: {
          x: r(a.x),
          y: r(a.y),
          width: r(a.w),
          height: r(a.h),
          rx: r(Math.min(a.strokeWidth * 1.5, a.w / 2, a.h / 2)),
          fill: a.fill ?? 'none',
          stroke: a.stroke,
          'stroke-width': a.strokeWidth,
          'stroke-linejoin': 'round',
        },
      };
    case 'ellipse':
      return {
        tag: 'ellipse',
        attrs: {
          cx: r(a.x + a.w / 2),
          cy: r(a.y + a.h / 2),
          rx: r(a.w / 2),
          ry: r(a.h / 2),
          fill: a.fill ?? 'none',
          stroke: a.stroke,
          'stroke-width': a.strokeWidth,
        },
      };
    case 'line':
    case 'arrow': {
      const g = arrowGeometry(a);
      return {
        tag: 'g',
        attrs: {},
        children: [
          {
            tag: 'path',
            attrs: {
              d: `M${r(g.shaft.x1)} ${r(g.shaft.y1)}L${r(g.shaft.x2)} ${r(g.shaft.y2)}`,
              stroke: a.stroke,
              'stroke-width': a.strokeWidth,
              'stroke-linecap': 'round',
              fill: 'none',
            },
          },
          ...g.heads.map(
            (pts): El => ({
              tag: 'polygon',
              attrs: {
                points: pts.map(([x, y]) => `${r(x)},${r(y)}`).join(' '),
                fill: a.stroke,
                stroke: a.stroke,
                'stroke-width': Math.max(1, a.strokeWidth * 0.5),
                'stroke-linejoin': 'round',
              },
            }),
          ),
        ],
      };
    }
    case 'text':
      return textElement(a);
    case 'step': {
      const rad = a.size / 2;
      return {
        tag: 'g',
        attrs: {},
        children: [
          {
            tag: 'circle',
            attrs: { cx: r(a.x), cy: r(a.y), r: r(rad), fill: a.color, stroke: '#FFFFFF', 'stroke-width': r(rad * 0.12) },
          },
          {
            tag: 'text',
            attrs: {
              x: r(a.x),
              y: r(a.y + a.size * 0.18),
              fill: contrastInk(a.color),
              'font-family': OVERLAY_FONT_FAMILY,
              'font-size': r(a.size * (a.n > 99 ? 0.36 : a.n > 9 ? 0.46 : 0.54)),
              'font-weight': 700,
              'text-anchor': 'middle',
            },
            text: String(a.n),
          },
        ],
      };
    }
    case 'redact':
      // Redaction is baked into the base raster (must not be reversible by removing an overlay).
      return null;
  }
}

export interface OverlaySpec {
  viewBox: string;
  elements: El[];
}

export function overlaySpec(edits: ImageEdits, imgW: number, imgH: number): OverlaySpec {
  const v = visibleRect(edits, imgW, imgH);
  const elements: El[] = [];
  for (const a of edits.annotations) {
    const el = annotationElement(a);
    if (el) elements.push(el);
  }
  return { viewBox: `${v.x} ${v.y} ${v.w} ${v.h}`, elements };
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

function elementToSvg(el: El): string {
  const attrs = Object.entries(el.attrs)
    .map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`)
    .join('');
  const inner = (el.text !== undefined ? escapeText(el.text) : '') + (el.children ?? []).map(elementToSvg).join('');
  return `<${el.tag}${attrs}>${inner}</${el.tag}>`;
}

/** Full overlay as an SVG string (used by print HTML). Empty overlays still render for layout parity. */
export function overlaySvg(edits: ImageEdits, imgW: number, imgH: number, className = 'shot-overlay'): string {
  const spec = overlaySpec(edits, imgW, imgH);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="${escapeAttr(className)}" viewBox="${spec.viewBox}" ` +
    `preserveAspectRatio="none" aria-hidden="true">${spec.elements.map(elementToSvg).join('')}</svg>`
  );
}
