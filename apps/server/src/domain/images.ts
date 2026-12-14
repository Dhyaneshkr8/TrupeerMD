import crypto from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import sharp, { type Metadata } from 'sharp';
import {
  EMPTY_EDITS,
  ImageEditsSchema,
  MAX_IMAGE_BYTES,
  imageUrl,
  migrateEdits,
  normalizeCrop,
  normalizeDisplayWidth,
  type ImageDto,
  type ImageEdits,
} from '@truppermd/shared';
import { nowIso, type DB } from '../db/index.ts';
import type { BlobStore } from '../storage/blobStore.ts';
import { Semaphore } from '../util/concurrency.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';

const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** ~120 MP — far above any real screenshot, low enough to stop decompression bombs. */
export const MAX_INPUT_PIXELS = 120_000_000;
const CURRENT_SCHEMA = 2;
/** Images decoded at once: one 120 MP decode is ~480 MB, so uploads queue instead of piling up in memory. */
const INGEST_PARALLELISM = 2;

interface ImageRow {
  id: string;
  document_id: string;
  blob_sha: string;
  current_rev: number;
  mime: string;
  width: number;
  height: number;
  has_alpha: number;
}

export interface ImageRecord {
  id: string;
  documentId: string;
  blobSha: string;
  mime: string;
  width: number;
  height: number;
  hasAlpha: boolean;
  rev: number;
}

export class ImageService {
  private readonly decodeSlots = new Semaphore(INGEST_PARALLELISM);

  constructor(
    private readonly db: DB,
    private readonly blobs: BlobStore,
  ) {}

  /** Validate (magic bytes, size, dimensions), normalise orientation, store original. */
  async ingest(documentId: string, input: Buffer): Promise<ImageDto> {
    if (input.byteLength === 0) throw badRequest('The file is empty');
    if (input.byteLength > MAX_IMAGE_BYTES) {
      throw new AppError(413, 'too_large', `Images must be under ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    }
    const type = await fileTypeFromBuffer(input);
    if (!type || !ALLOWED_MIME.has(type.mime)) {
      throw new AppError(415, 'unsupported_media_type', 'Only PNG, JPEG, WebP and GIF images are supported');
    }
    // Everything that decodes pixels runs inside a slot (bounded memory under concurrent uploads).
    const { data, width, height, hasAlpha } = await this.decodeSlots.run(() => this.normalise(input));

    const sha = await this.blobs.put(data);
    const id = crypto.randomUUID();
    const now = nowIso();
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT OR IGNORE INTO blobs (sha256, mime, bytes, width, height, has_alpha) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(sha, type.mime, data.byteLength, width, height, hasAlpha ? 1 : 0);
      this.db
        .prepare('INSERT INTO images (id, document_id, blob_sha, current_rev, created_at) VALUES (?, ?, ?, 1, ?)')
        .run(id, documentId, sha, now);
      this.db
        .prepare(
          'INSERT INTO image_revisions (image_id, rev, edits_json, created_at, schema_version) VALUES (?, 1, ?, ?, ?)',
        )
        .run(id, JSON.stringify(EMPTY_EDITS), now, CURRENT_SCHEMA);
    })();
    return this.get(id);
  }

  /** Header check, EXIF-rotation bake, full-decode validation and alpha detection. */
  private async normalise(input: Buffer) {
    let data = input;
    let meta: Metadata;
    try {
      meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    } catch {
      throw new AppError(415, 'unsupported_media_type', 'This image could not be read (corrupt or too large)');
    }
    let { width = 0, height = 0 } = meta;
    let decoded = false;
    // Bake EXIF rotation so every renderer agrees on the pixel grid annotations live in.
    if (meta.orientation && meta.orientation > 1) {
      let pipeline = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
      // Re-encode near-losslessly: the default JPEG/WebP quality would visibly degrade the stored original.
      if (meta.format === 'jpeg') pipeline = pipeline.jpeg({ quality: 97, chromaSubsampling: '4:4:4', mozjpeg: true });
      else if (meta.format === 'webp') pipeline = pipeline.webp({ lossless: true });
      const out = await pipeline.toBuffer({ resolveWithObject: true }).catch(() => {
        throw new AppError(415, 'unsupported_media_type', 'This image could not be read (corrupt or truncated)');
      });
      data = out.data;
      width = out.info.width;
      height = out.info.height;
      decoded = true; // a full decode just succeeded, so corrupt files were already rejected
    }
    if (!width || !height) throw new AppError(415, 'unsupported_media_type', 'Image has no dimensions');
    // metadata() only reads the header: fully decode once so truncated/corrupt files are rejected
    // here (415) instead of failing later in every render and export. Alpha needs the pixel stats anyway.
    let hasAlpha = false;
    if (meta.hasAlpha) {
      // An alpha channel that is fully opaque everywhere is treated as opaque.
      hasAlpha = !(await this.decodeCheck(data)).isOpaque;
    } else if (!decoded) {
      await this.decodeCheck(data);
    }
    return { data, width, height, hasAlpha };
  }

  /** Decode every pixel (throws 415 on truncated or corrupt data). */
  private async decodeCheck(data: Buffer) {
    try {
      return await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS }).stats();
    } catch {
      throw new AppError(415, 'unsupported_media_type', 'This image could not be read (corrupt or truncated)');
    }
  }

  findRecord(id: string): ImageRecord | null {
    const row = this.db
      .prepare(
        `SELECT i.id, i.document_id, i.blob_sha, i.current_rev, b.mime, b.width, b.height, b.has_alpha
         FROM images i JOIN blobs b ON b.sha256 = i.blob_sha WHERE i.id = ?`,
      )
      .get(id) as ImageRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      documentId: row.document_id,
      blobSha: row.blob_sha,
      mime: row.mime,
      width: row.width,
      height: row.height,
      hasAlpha: row.has_alpha === 1,
      rev: row.current_rev,
    };
  }

  record(id: string): ImageRecord {
    const r = this.findRecord(id);
    if (!r) throw notFound('Image');
    return r;
  }

  edits(id: string, rev: number): ImageEdits {
    const row = this.db
      .prepare('SELECT edits_json FROM image_revisions WHERE image_id = ? AND rev = ?')
      .get(id, rev) as { edits_json: string } | undefined;
    if (!row) throw notFound('Image revision');
    return migrateEdits(JSON.parse(row.edits_json));
  }

  get(id: string): ImageDto {
    const r = this.record(id);
    return {
      id: r.id,
      documentId: r.documentId,
      url: imageUrl(r.id),
      width: r.width,
      height: r.height,
      mime: r.mime,
      hasAlpha: r.hasAlpha,
      rev: r.rev,
      edits: this.edits(r.id, r.rev),
    };
  }

  /** Every save is a new immutable revision; stale baseRev is a conflict unless forced. */
  saveEdits(id: string, edits: ImageEdits, baseRev: number, force = false): ImageDto {
    const checked = ImageEditsSchema.safeParse(edits);
    if (!checked.success) throw badRequest('Invalid image edits', checked.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const parsed = checked.data;
    return this.db
      .transaction(() => {
        const r = this.record(id);
        if (r.rev !== baseRev && !force) throw conflict('Image was edited elsewhere', { current: this.get(id) });
        const normalized: ImageEdits = { ...parsed, crop: normalizeCrop(parsed.crop, r.width, r.height) };
        const dw = normalizeDisplayWidth(parsed.displayWidth);
        if (dw === undefined) delete normalized.displayWidth;
        else normalized.displayWidth = dw;
        this.appendRevision(id, normalized);
        return this.get(id);
      })
      .immediate();
  }

  /** Append a revision and make it current. Returns the new rev number. */
  appendRevision(id: string, edits: ImageEdits): number {
    const { maxRev } = this.db
      .prepare('SELECT MAX(rev) AS maxRev FROM image_revisions WHERE image_id = ?')
      .get(id) as { maxRev: number };
    const next = maxRev + 1;
    this.db
      .prepare(
        'INSERT INTO image_revisions (image_id, rev, edits_json, created_at, schema_version) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, next, JSON.stringify(edits), nowIso(), CURRENT_SCHEMA);
    this.db.prepare('UPDATE images SET current_rev = ? WHERE id = ?').run(next, id);
    return next;
  }

  /** Copy an image (same blob, given or current edits) into another document. */
  clone(id: string, documentId: string, edits?: ImageEdits): ImageDto {
    const newId = crypto.randomUUID();
    const now = nowIso();
    // IMMEDIATE: this reads before it writes, and the export worker writes to the same file.
    this.db
      .transaction(() => {
        const src = this.record(id);
        const json = JSON.stringify(edits ?? this.edits(id, src.rev));
        this.db
          .prepare('INSERT INTO images (id, document_id, blob_sha, current_rev, created_at) VALUES (?, ?, ?, 1, ?)')
          .run(newId, documentId, src.blobSha, now);
        this.db
          .prepare(
            'INSERT INTO image_revisions (image_id, rev, edits_json, created_at, schema_version) VALUES (?, 1, ?, ?, ?)',
          )
          .run(newId, json, now, CURRENT_SCHEMA);
      })
      .immediate();
    return this.get(newId);
  }
}
