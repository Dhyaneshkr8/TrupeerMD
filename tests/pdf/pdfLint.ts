/** PDF inspection helpers for the print lint suite (pdfjs-dist legacy build + @napi-rs/canvas). */
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api.js';
import { PAGE_MARGIN_MM } from '@truppermd/shared';

const OPS = pdfjs.OPS as unknown as Record<string, number>;
export const PT_PER_MM = 72 / 25.4;

export async function loadPdf(data: Buffer | Uint8Array): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]).promise;
}

type M = [number, number, number, number, number, number];
const mul = (m: M, c: M): M => [
  m[0] * c[0] + m[1] * c[2],
  m[0] * c[1] + m[1] * c[3],
  m[2] * c[0] + m[3] * c[2],
  m[2] * c[1] + m[3] * c[3],
  m[4] * c[0] + m[5] * c[2] + c[4],
  m[4] * c[1] + m[5] * c[3] + c[5],
];

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface PaintedImage {
  name: string;
  /** Pixel size of the image XObject. */
  pxW: number;
  pxH: number;
  /** Painted rectangle in PDF user space (points, origin bottom-left). */
  rect: Rect;
}

/** Every image painted on the page with its placement (CTM tracked through save/restore/cm/forms). */
export async function paintedImages(page: PDFPageProxy): Promise<PaintedImage[]> {
  const ops = await page.getOperatorList();
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const stack: M[] = [];
  const out: PaintedImage[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(args as M, ctm);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = args[0] as M | null;
      if (m) ctm = mul(m, ctm);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat || fn === OPS.paintInlineImageXObject) {
      const [name, w, h] = args as [string, number, number];
      const pts = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([x, y]) => [x! * ctm[0] + y! * ctm[2] + ctm[4], x! * ctm[1] + y! * ctm[3] + ctm[5]] as const);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      out.push({
        name: typeof name === 'string' ? name : 'inline',
        pxW: w,
        pxH: h,
        rect: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
      });
    }
  }
  return out;
}

/** Decoded pixels of an image XObject (after getOperatorList has run for the page). */
export async function imageData(page: PDFPageProxy, name: string): Promise<{ width: number; height: number; data: Uint8ClampedArray; channels: number }> {
  const objs = name.startsWith('g_') ? page.commonObjs : page.objs;
  const img = await new Promise<{ width: number; height: number; data: Uint8ClampedArray; kind: number }>((resolve) =>
    objs.get(name, resolve as (o: unknown) => void),
  );
  const channels = img.data.length / (img.width * img.height);
  return { width: img.width, height: img.height, data: img.data, channels };
}

/** Content box in PDF points (origin bottom-left). */
export function contentBoxPt(page: PDFPageProxy): Rect {
  const [, , w, h] = page.view as [number, number, number, number];
  return {
    x0: PAGE_MARGIN_MM.left * PT_PER_MM,
    x1: w - PAGE_MARGIN_MM.right * PT_PER_MM,
    y0: PAGE_MARGIN_MM.bottom * PT_PER_MM,
    y1: h - PAGE_MARGIN_MM.top * PT_PER_MM,
  };
}

export interface TextLine {
  /** Baseline y (points, origin bottom-left). */
  y: number;
  size: number;
  text: string;
}

/** Text grouped into visual lines (top to bottom). */
export async function textLines(page: PDFPageProxy): Promise<TextLine[]> {
  const tc = await page.getTextContent();
  const lines: TextLine[] = [];
  for (const it of tc.items) {
    if (!('str' in it) || !it.str.trim()) continue;
    const y = it.transform[5] as number;
    const size = Math.hypot(it.transform[2] as number, it.transform[3] as number);
    const line = lines.find((l) => Math.abs(l.y - y) < 2.5);
    if (line) {
      line.text += (line.text.endsWith(' ') || it.str.startsWith(' ') ? '' : ' ') + it.str;
      line.size = Math.max(line.size, size);
    } else lines.push({ y, size, text: it.str });
  }
  return lines.sort((a, b) => b.y - a.y);
}

export async function pageText(page: PDFPageProxy): Promise<string> {
  const tc = await page.getTextContent();
  return tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('');
}

/** Rasterise a page to RGBA. */
export async function rasterize(page: PDFPageProxy, scale: number) {
  const vp = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport: vp }).promise;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: img.data, png: () => canvas.toBuffer('image/png') };
}

/** Points rect → canvas pixel rect at `scale` (canvas origin is top-left). */
export function toCanvas(r: Rect, pageH: number, scale: number) {
  return { left: r.x0 * scale, right: r.x1 * scale, top: (pageH - r.y1) * scale, bottom: (pageH - r.y0) * scale };
}
