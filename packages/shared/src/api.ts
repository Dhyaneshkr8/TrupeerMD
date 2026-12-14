import { z } from 'zod';
import { ImageEditsSchema, type ImageEdits } from './edits.ts';

/** Shared API contract (request schemas + response DTOs). */

/** Largest markdown body, in UTF-8 bytes (enforced by `MarkdownSchema`, not just in UTF-16 units). */
export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** RFC 4122 shape, lowercase (ids are minted with `crypto.randomUUID()`); one definition for URLs and schemas. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UuidSchema = z.string().regex(UUID_RE, 'Invalid id');

/** Markdown text limited by real UTF-8 size. `max` rejects early by length (chars ≤ bytes), the refine is exact. */
const MarkdownSchema = z
  .string()
  .max(MAX_MARKDOWN_BYTES)
  .refine((s) => s.length * 3 <= MAX_MARKDOWN_BYTES || new TextEncoder().encode(s).length <= MAX_MARKDOWN_BYTES, {
    message: `Markdown exceeds ${MAX_MARKDOWN_BYTES} bytes`,
  });

const PageSizeSchema = z.enum(['A4', 'Letter']);
export type PageSize = z.infer<typeof PageSizeSchema>;

export const CreateDocumentSchema = z.object({
  markdown: MarkdownSchema.default(''),
});

export const SaveDocumentSchema = z.object({
  markdown: MarkdownSchema,
  baseRev: z.number().int().min(0),
  /** When true, a stale baseRev does not 409: the server snapshots the other state as a version and writes ours. */
  force: z.boolean().optional(),
});

export const SaveEditsSchema = z.object({
  edits: ImageEditsSchema,
  baseRev: z.number().int().min(0),
  force: z.boolean().optional(),
});

/**
 * Normalise a user-typed page selection ("1-3, 5") to canonical form ("1-3,5"), or null when blank.
 * Throws on anything else. Ranges must be ascending and 1-based; overlap is allowed (Chromium
 * de-duplicates) but we reject descending ranges instead of guessing.
 */
export function normalizePageRange(input: string): string | null {
  const raw = input.replace(/\s+/g, '');
  if (!raw) return null;
  if (raw.length > 100) throw new Error('Page range is too long');
  const parts = raw.split(',');
  const out: string[] = [];
  for (const part of parts) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (!m) throw new Error(`“${part}” is not a page or range like 3 or 2-5`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) throw new Error(`“${part}” is not a valid ascending page range`);
    out.push(a === b ? String(a) : `${a}-${b}`);
  }
  return out.join(',');
}

const PageRangeSchema = z
  .string()
  .max(100)
  .transform((v, ctx) => {
    try {
      return normalizePageRange(v);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: (e as Error).message });
      return z.NEVER;
    }
  })
  .nullish();

export const CreateExportSchema = z.object({
  pageSize: PageSizeSchema.default('A4'),
  /** Optional page selection, e.g. "1-3,5". Blank/omitted = every page. */
  pages: PageRangeSchema,
  /** Client asserts which document revision it is looking at; server exports exactly that. */
  rev: z.number().int().min(0).optional(),
});

export const CreateVersionSchema = z.object({
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
});

/** `null` or blank clears the custom name (the title follows the first heading again). */
export const RenameDocumentSchema = z.object({
  title: z.string().max(500).nullable(),
});

export const CopyDocumentSchema = z.object({
  versionId: UuidSchema.optional(),
});

export const CloneImageSchema = z.object({
  documentId: UuidSchema,
});

export interface DocumentSummary {
  id: string;
  title: string;
  rev: number;
  updatedAt: string;
}

export interface DocumentDto extends DocumentSummary {
  markdown: string;
  createdAt: string;
}

export interface ImageDto {
  id: string;
  documentId: string;
  url: string;
  width: number;
  height: number;
  mime: string;
  hasAlpha: boolean;
  rev: number;
  edits: ImageEdits;
}

export type ExportStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface ExportWarning {
  code: 'missing_alt' | 'external_image' | 'missing_image';
  message: string;
}

export interface SearchSnippet {
  /** 1-based line in the markdown source. */
  line: number;
  before: string;
  match: string;
  after: string;
}

export interface SearchResultDto {
  documentId: string;
  title: string;
  /** True when the (displayed) title itself matches. */
  titleMatch: boolean;
  /** Total matches in the body (snippets are capped). */
  count: number;
  snippets: SearchSnippet[];
}

export interface SearchResponseDto {
  query: string;
  results: SearchResultDto[];
  /** More documents matched than were returned. */
  truncated: boolean;
}

export const SEARCH_MAX_QUERY = 200;

export interface ExportJobDto {
  id: string;
  documentId: string;
  documentTitle: string;
  docRev: number;
  pageSize: PageSize;
  /** Page selection the export was limited to, or null for the whole document. */
  pages: string | null;
  status: ExportStatus;
  /** Jobs ahead of this one (queued only). */
  queuePosition: number | null;
  attempts: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  downloadUrl: string | null;
  bytes: number | null;
  pageCount: number | null;
  warnings: ExportWarning[];
}

export type VersionReason = 'auto' | 'image-edit' | 'import' | 'pre-restore' | 'restore' | 'manual' | 'conflict';

export interface VersionSummaryDto {
  id: string;
  documentId: string;
  docRev: number;
  reason: VersionReason;
  label: string | null;
  description: string | null;
  title: string;
  createdAt: string;
  imageCount: number;
}

export interface VersionDto extends VersionSummaryDto {
  markdown: string;
  /** imageId -> { rev, edits, width, height } at the time of the version. */
  images: Record<string, { rev: number; edits: ImageEdits; width: number; height: number }>;
}

export interface HealthDto {
  status: 'ok';
  worker: 'up' | 'down' | 'embedded';
  queue: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

const IMAGE_URL_RE = new RegExp(`^/api/images/(${UUID_RE.source.slice(1, -1)})$`);

/** Extract the image id from a stored image URL (query/hash ignored). */
export function imageIdFromUrl(url: string): string | null {
  const m = IMAGE_URL_RE.exec(url.split(/[?#]/)[0] ?? '');
  return m ? m[1]! : null;
}

/** Canonical URL stored in markdown. Never carries a query string. */
export function imageUrl(id: string): string {
  return `/api/images/${id}`;
}

/** URL of the server-rendered base raster (crop + redactions baked) for display. */
export function imageRenderUrl(id: string, rev: number, width?: number): string {
  return `/api/images/${id}/render?rev=${rev}${width ? `&w=${Math.round(width)}` : ''}`;
}

// ---- bookmarks -----------------------------------------------------------------------------

export const BookmarkGroupNameSchema = z.object({ name: z.string().trim().min(1).max(80) });
/** `groupId: null` = bookmarked at the top level (not in a group). */
export const SetBookmarkSchema = z.object({ groupId: UuidSchema.nullable() });

export interface BookmarkGroupDto {
  id: string;
  name: string;
  position: number;
}
export interface BookmarkDto {
  documentId: string;
  groupId: string | null;
  position: number;
}
export interface BookmarksDto {
  groups: BookmarkGroupDto[];
  bookmarks: BookmarkDto[];
}
