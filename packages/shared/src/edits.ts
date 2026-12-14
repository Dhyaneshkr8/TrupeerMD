import { z } from 'zod';

/**
 * Non-destructive image edits (schema v2).
 *
 * All coordinates are in ORIGINAL image pixels, regardless of crop or display size.
 * That single convention is what keeps editor, inline display and PDF pixel-aligned:
 * every renderer maps the same numbers through the same viewBox.
 *
 * Array order is z-order. Redactions are a pixel operation and are always baked into the
 * raster underneath vector annotations (so the original pixels never leave the server).
 */

// zod 4 numbers already reject NaN/±Infinity, so no `.finite()` is needed.
const finite = z.number();
const coord = finite.min(-100_000).max(100_000);
const size = finite.min(0).max(100_000);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected #rrggbb');
const id = z.string().min(1).max(64);
const strokeWidth = finite.min(0.5).max(400);

const RectSchema = z.object({
  id,
  type: z.literal('rect'),
  x: coord,
  y: coord,
  w: size,
  h: size,
  stroke: color,
  strokeWidth,
  fill: color.nullable(),
});

const EllipseSchema = RectSchema.extend({ type: z.literal('ellipse') });

const LineSchema = z.object({
  id,
  type: z.literal('line'),
  x1: coord,
  y1: coord,
  x2: coord,
  y2: coord,
  stroke: color,
  strokeWidth,
});

const ArrowSchema = LineSchema.extend({
  type: z.literal('arrow'),
  head: z.enum(['end', 'both']).default('end'),
});

const TextStyleSchema = z.enum(['plain', 'outline', 'box', 'pill']);

const TextSchema = z.object({
  id,
  type: z.literal('text'),
  x: coord,
  y: coord,
  /** Explicit lines only (split on \n) — no auto-wrap, so layout is renderer-independent. */
  text: z.string().max(2000),
  fontSize: finite.min(4).max(800),
  color,
  style: TextStyleSchema.default('plain'),
  /** Fill of the box/pill style (ignored for plain/outline). */
  background: color.nullable(),
  /** Measured box (original px) captured by the editor with the bundled font. */
  w: size,
  h: size,
});

const RedactModeSchema = z.enum(['pixelate', 'blur', 'blackout']);

const RedactSchema = z.object({
  id,
  type: z.literal('redact'),
  x: coord,
  y: coord,
  w: size,
  h: size,
  mode: RedactModeSchema,
  /** 1 (light) .. 3 (heavy). */
  strength: z.number().int().min(1).max(3),
});

const StepSchema = z.object({
  id,
  type: z.literal('step'),
  /** Centre of the badge. */
  x: coord,
  y: coord,
  n: z.number().int().min(1).max(999),
  color,
  /** Badge diameter in original px. */
  size: finite.min(8).max(800),
});

const AnnotationSchema = z.discriminatedUnion('type', [
  RectSchema,
  EllipseSchema,
  LineSchema,
  ArrowSchema,
  TextSchema,
  RedactSchema,
  StepSchema,
]);

/** Narrowest a screenshot may be displayed, as a fraction of the content width. */
export const MIN_DISPLAY_WIDTH = 0.2;

const CropSchema = z.object({ x: size, y: size, w: size.min(1), h: size.min(1) });

export const ImageEditsSchema = z.object({
  version: z.literal(2),
  crop: CropSchema.nullable(),
  annotations: z
    .array(AnnotationSchema)
    .max(500)
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((a, i) => {
        if (seen.has(a.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `Duplicate annotation id "${a.id}"` });
        seen.add(a.id);
      });
    }),
  /**
   * Display width as a fraction of the content column (editor and PDF). Absent = full width.
   * Purely presentational: it never changes the pixels (see `rasterKey`).
   */
  displayWidth: z.number().min(MIN_DISPLAY_WIDTH).max(1).optional(),
});

export type LineAnnotation = z.infer<typeof LineSchema>;
export type ArrowAnnotation = z.infer<typeof ArrowSchema>;
export type TextAnnotation = z.infer<typeof TextSchema>;
export type TextStyle = z.infer<typeof TextStyleSchema>;
export type RedactAnnotation = z.infer<typeof RedactSchema>;
export type RedactMode = z.infer<typeof RedactModeSchema>;
export type Annotation = z.infer<typeof AnnotationSchema>;
export type Crop = z.infer<typeof CropSchema>;
export type ImageEdits = z.infer<typeof ImageEditsSchema>;

/** Deeply frozen: callers that need to change it must copy (`{ ...EMPTY_EDITS, annotations: [...] }`). */
export const EMPTY_EDITS: ImageEdits = Object.freeze({
  version: 2,
  crop: null,
  annotations: Object.freeze([]) as unknown as ImageEdits['annotations'],
}) as ImageEdits;

const freshEmptyEdits = (): ImageEdits => ({ version: 2, crop: null, annotations: [] });

/** Stored edits carry a schema version this build does not understand (e.g. written by a newer release). */
export class UnsupportedEditsVersion extends Error {
  constructor(readonly version: unknown) {
    super(`Unsupported image edits version: ${String(version)}`);
    this.name = 'UnsupportedEditsVersion';
  }
}

/** v1 text had no measured box; estimate it from the text so the schema's required w/h are present. */
function estimateTextBox(x: Record<string, unknown>): { w: number; h: number } {
  const fontSize = typeof x.fontSize === 'number' && x.fontSize > 0 ? x.fontSize : 20;
  const lines = String(x.text ?? '').split('\n');
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return { w: Math.round(longest * fontSize * 0.6), h: Math.round(lines.length * fontSize * 1.25) };
}

/** Give repeated ids a stable suffix so previously stored data keeps loading under the uniqueness rule. */
function dedupeIds(list: unknown[]): unknown[] {
  const seen = new Set<string>();
  return list.map((a) => {
    const x = a as { id?: unknown };
    if (typeof x?.id !== 'string') return a;
    let id = x.id;
    for (let n = 2; seen.has(id); n++) id = `${x.id}-${n}`;
    seen.add(id);
    return id === x.id ? a : { ...x, id };
  });
}

/**
 * Upgrade any stored edits (v1 or v2) to the current schema. Pure and idempotent.
 * - null / undefined / an empty object → fresh empty edits.
 * - v1 → v2: `blur` became `redact{mode:'blur'}` (default strength 2), arrows gained `head`, text gained
 *   `style`, `background` and a measured box (estimated).
 * - any other version → `UnsupportedEditsVersion` (never silently dropped).
 */
export function migrateEdits(raw: unknown): ImageEdits {
  if (raw === null || raw === undefined) return freshEmptyEdits();
  if (typeof raw !== 'object' || Array.isArray(raw)) return ImageEditsSchema.parse(raw); // throws a ZodError
  const input = raw as { version?: number; crop?: unknown; annotations?: unknown[] };
  if (input.version === undefined && input.crop === undefined && input.annotations === undefined) return freshEmptyEdits();
  if (input.version === 1) {
    const annotations = (input.annotations ?? []).map((a) => {
      const x = a as Record<string, unknown>;
      if (x.type === 'blur') return { strength: 2, ...x, type: 'redact', mode: 'blur' };
      if (x.type === 'arrow') return { head: 'end', ...x };
      if (x.type === 'text') return { background: null, ...estimateTextBox(x), style: x.background ? 'box' : 'plain', ...x };
      return x;
    });
    return ImageEditsSchema.parse({ version: 2, crop: input.crop ?? null, annotations: dedupeIds(annotations) });
  }
  if (input.version !== 2) throw new UnsupportedEditsVersion(input.version);
  return ImageEditsSchema.parse({ ...input, annotations: dedupeIds(input.annotations ?? []) });
}

/** Canonical display width: rounded to 1%, and `undefined` when it is (effectively) full width. */
export function normalizeDisplayWidth(w: number | undefined): number | undefined {
  if (w === undefined || !Number.isFinite(w)) return undefined;
  const r = Math.round(Math.max(MIN_DISPLAY_WIDTH, Math.min(1, w)) * 100) / 100;
  return r >= 0.995 ? undefined : r;
}

/** Clamp a crop to image bounds; returns null when it covers the whole image. */
export function normalizeCrop(crop: Crop | null, imgW: number, imgH: number): Crop | null {
  if (!crop) return null;
  const x = Math.max(0, Math.min(Math.round(crop.x), imgW - 1));
  const y = Math.max(0, Math.min(Math.round(crop.y), imgH - 1));
  const w = Math.max(1, Math.min(Math.round(crop.w), imgW - x));
  const h = Math.max(1, Math.min(Math.round(crop.h), imgH - y));
  if (x === 0 && y === 0 && w === imgW && h === imgH) return null;
  return { x, y, w, h };
}

/** The visible region of the image in original pixel space. */
export function visibleRect(edits: ImageEdits, imgW: number, imgH: number): Crop {
  return normalizeCrop(edits.crop, imgW, imgH) ?? { x: 0, y: 0, w: imgW, h: imgH };
}

/** Scale factor so default stroke sizes look the same on a 4K capture as on a 1600px one. */
export function annotationScale(imgW: number): number {
  return Math.max(1, imgW / 1600);
}

/** Stroke widths for size keys 1–6 (CleanShot convention), in original px at scale 1. */
export const STROKE_PRESETS = [2, 4, 6, 8, 12, 16] as const;
/** Font sizes for size keys 1–6 when the text tool is active. */
export const FONT_PRESETS = [14, 18, 24, 32, 44, 60] as const;

/** Pixelate block size (original px) for a redaction strength. */
export function pixelBlock(strength: number, imgW: number): number {
  const s = Math.max(1, Math.min(3, strength));
  return Math.max(10, Math.round(imgW * 0.009)) * [0, 1, 1.6, 2.4][s]!;
}

/** Gaussian sigma (original px) for blur-mode redaction. */
export function blurSigma(strength: number, imgW: number): number {
  return Math.round([0, 8, 13, 20][Math.max(1, Math.min(3, strength))]! * annotationScale(imgW));
}

export const BLACKOUT_COLOR = '#1C1A16';
