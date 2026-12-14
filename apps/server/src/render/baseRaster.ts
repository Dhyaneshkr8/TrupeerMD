import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import { fnv1a, mulberry32, rasterKey } from '@truppermd/annotations';
import {
  BLACKOUT_COLOR,
  blurSigma,
  pixelBlock,
  visibleRect,
  type ImageEdits,
  type RedactAnnotation,
} from '@truppermd/shared';
import { MAX_INPUT_PIXELS } from '../domain/images.ts';
import { sha256, writeFileAtomic, type BlobStore } from '../storage/blobStore.ts';
import { mapLimit } from '../util/concurrency.ts';

/** Bump when raster output changes (invalidates the cache). */
const RASTER_VERSION = 'r3';
/** Redaction patches decoded at once: each one reads the full source image, so keep the memory spike small. */
const REDACTION_PARALLELISM = 2;
/** Unsaved-edit previews live in memory only (a drag fires many); this bounds them. */
const PREVIEW_CACHE_BYTES = 64 * 1024 * 1024;
/** Orphaned *.tmp files (a crash mid-write) older than this are swept by prune(). */
const STALE_TMP_MS = 60 * 60_000;

export interface RasterSource {
  blobSha: string;
  mime: string;
  width: number;
  height: number;
  hasAlpha: boolean;
}

export interface Raster {
  data: Buffer;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}

const clampRect = (r: { x: number; y: number; w: number; h: number }, W: number, H: number) => {
  const left = Math.max(0, Math.floor(r.x));
  const top = Math.max(0, Math.floor(r.y));
  const right = Math.min(W, Math.ceil(r.x + r.w));
  const bottom = Math.min(H, Math.ceil(r.y + r.h));
  return { left, top, width: right - left, height: bottom - top };
};

/**
 * Redaction patch. Pixelation uses seeded per-block jitter (seed = blob + annotation id) so that
 *  - the same edits always produce the same bytes (deterministic exports), and
 *  - the mosaic cannot be reversed by brute-force re-pixelating candidate text (CleanShot-style).
 */
async function redactPatch(
  src: Buffer,
  a: RedactAnnotation,
  img: RasterSource,
): Promise<OverlayOptions | null> {
  const r = clampRect(a, img.width, img.height);
  if (r.width < 1 || r.height < 1) return null;
  if (a.mode === 'blackout') {
    const patch = await sharp({
      create: { width: r.width, height: r.height, channels: 4, background: BLACKOUT_COLOR },
    })
      .png()
      .toBuffer();
    return { input: patch, left: r.left, top: r.top };
  }
  const strength = a.mode === 'blur' ? Math.max(1, a.strength - 1) : a.strength;
  const block = Math.max(2, Math.round(pixelBlock(Math.max(1, strength), img.width)));
  const sw = Math.max(1, Math.ceil(r.width / block));
  const sh = Math.max(1, Math.ceil(r.height / block));
  const small = await sharp(src, { limitInputPixels: MAX_INPUT_PIXELS })
    .extract(r)
    .ensureAlpha()
    .resize(sw, sh, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const px = small.data;
  const rand = mulberry32(fnv1a(`${img.blobSha}|${a.id}`));
  for (let i = 0; i < px.length; i += 4) {
    const j = Math.round((rand() - 0.5) * 36);
    for (let c = 0; c < 3; c++) px[i + c] = Math.max(0, Math.min(255, px[i + c]! + j));
    px[i + 3] = 255; // redaction is always opaque — never leak through transparency
  }
  let up = sharp(px, { raw: { width: small.info.width, height: small.info.height, channels: 4 } }).resize(
    r.width,
    r.height,
    { fit: 'fill', kernel: 'nearest' },
  );
  if (a.mode === 'blur') {
    const pixelated = await up.png().toBuffer();
    up = sharp(pixelated).blur(Math.max(0.3, blurSigma(a.strength, img.width)));
  }
  return { input: await up.png().toBuffer(), left: r.left, top: r.top };
}

/**
 * The "base raster": original pixels with redactions burned in, then cropped, then (optionally)
 * downscaled. This is the ONLY form of a screenshot that is ever shown outside the annotator, so
 * redacted pixels never reach the PDF or a display image.
 */
export async function buildBaseRaster(
  blobs: BlobStore,
  img: RasterSource,
  edits: ImageEdits,
  targetWidth?: number,
): Promise<Raster> {
  const original = await blobs.get(img.blobSha);
  const redactions = edits.annotations.filter((a): a is RedactAnnotation => a.type === 'redact');
  let working = original;
  if (redactions.length) {
    const patches = (await mapLimit(redactions, REDACTION_PARALLELISM, (a) => redactPatch(original, a, img))).filter(
      (p): p is OverlayOptions => !!p,
    );
    // Lossless intermediate; composite in z-order.
    working = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS }).composite(patches).png().toBuffer();
  }
  const vis = visibleRect(edits, img.width, img.height);
  const crop = clampRect(vis, img.width, img.height);
  let pipeline = sharp(working, { limitInputPixels: MAX_INPUT_PIXELS });
  if (crop.left !== 0 || crop.top !== 0 || crop.width !== img.width || crop.height !== img.height) {
    pipeline = pipeline.extract(crop);
  }
  let outW = crop.width;
  let outH = crop.height;
  if (targetWidth && targetWidth < crop.width) {
    outW = Math.max(1, Math.round(targetWidth));
    outH = Math.max(1, Math.round((crop.height * outW) / crop.width));
    pipeline = pipeline.resize(outW, outH, { fit: 'fill', kernel: 'lanczos3' });
  }
  // Fixed encoder settings and no metadata => identical bytes for identical inputs.
  // JPEG stays JPEG only without redactions (no second lossy pass over burned-in patches).
  if (img.mime === 'image/jpeg' && !img.hasAlpha && redactions.length === 0) {
    const data = await pipeline.jpeg({ quality: 92, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
    return { data, mime: 'image/jpeg', width: outW, height: outH };
  }
  const data = await pipeline.png({ compressionLevel: 9, adaptiveFiltering: false }).toBuffer();
  return { data, mime: 'image/png', width: outW, height: outH };
}

/** Disk cache + in-flight dedupe for base rasters (shared by display route and export worker). */
export class RasterCache {
  private readonly inflight = new Map<string, Promise<Raster>>();
  /** key -> raster, most recently used last (Map keeps insertion order; hits are re-inserted). */
  private readonly previews = new Map<string, Raster>();
  private previewBytes = 0;

  constructor(
    private readonly blobs: BlobStore,
    private readonly dir: string,
  ) {
    fs.mkdirSync(dir, { recursive: true });
  }

  key(img: RasterSource, edits: ImageEdits, width?: number) {
    return sha256(`${RASTER_VERSION}|${img.blobSha}|${rasterKey(edits)}|${width ?? 'full'}`);
  }

  /** True when no processing is needed (serve the original as-is). */
  static isIdentity(img: RasterSource, edits: ImageEdits, width?: number) {
    return (
      !edits.crop && !edits.annotations.some((a) => a.type === 'redact') && (!width || width >= img.width)
    );
  }

  async get(img: RasterSource, edits: ImageEdits, width?: number): Promise<Raster> {
    const key = this.key(img, edits, width);
    const hit = this.inflight.get(key);
    if (hit) return hit;
    const p = this.load(key, img, edits, width).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /**
   * Raster for UNSAVED edits (annotator live preview). Never touches the disk cache: every drag step
   * is a distinct key, so persisting them would fill the disk. Bounded in-memory LRU instead.
   */
  async preview(img: RasterSource, edits: ImageEdits, width?: number): Promise<Raster> {
    const key = this.key(img, edits, width);
    const hit = this.previews.get(key);
    if (hit) {
      this.previews.delete(key);
      this.previews.set(key, hit);
      return hit;
    }
    const pending = this.inflight.get(`preview:${key}`);
    if (pending) return pending;
    const p = buildBaseRaster(this.blobs, img, edits, width)
      .then((r) => {
        this.previews.set(key, r);
        this.previewBytes += r.data.byteLength;
        for (const [k, v] of this.previews) {
          if (this.previewBytes <= PREVIEW_CACHE_BYTES || k === key) break;
          this.previews.delete(k);
          this.previewBytes -= v.data.byteLength;
        }
        return r;
      })
      .finally(() => this.inflight.delete(`preview:${key}`));
    this.inflight.set(`preview:${key}`, p);
    return p;
  }

  private async load(key: string, img: RasterSource, edits: ImageEdits, width?: number): Promise<Raster> {
    const meta = path.join(this.dir, `${key}.json`);
    const file = path.join(this.dir, `${key}.bin`);
    try {
      const m = JSON.parse(await fsp.readFile(meta, 'utf8')) as Omit<Raster, 'data'>;
      const data = await fsp.readFile(file);
      // LRU signal for prune(); best-effort (a concurrent prune may have removed the files).
      const now = new Date();
      fsp.utimes(file, now, now).catch(() => undefined);
      return { ...m, data };
    } catch {
      /* miss */
    }
    const r = await buildBaseRaster(this.blobs, img, edits, width);
    await writeFileAtomic(file, r.data);
    await writeFileAtomic(meta, Buffer.from(JSON.stringify({ mime: r.mime, width: r.width, height: r.height })));
    return r;
  }

  /**
   * Keep the cache directory under `maxBytes` by evicting least-recently-used entries (mtime is
   * refreshed on every hit). Safe against the export worker sharing this directory: metadata is
   * removed first so a reader sees a clean miss, and a read that races a delete just rebuilds.
   * Returns the number of evicted entries.
   */
  async prune(maxBytes: number): Promise<number> {
    let names: string[];
    try {
      names = await fsp.readdir(this.dir);
    } catch {
      return 0;
    }
    const entries: { key: string; size: number; used: number }[] = [];
    let total = 0;
    for (const n of names) {
      if (n.endsWith('.tmp')) {
        // Temp files of crashed writes (live writers finish within seconds).
        const file = path.join(this.dir, n);
        const st = await fsp.stat(file).catch(() => null);
        if (st && Date.now() - st.mtimeMs > STALE_TMP_MS) await fsp.rm(file, { force: true });
        continue;
      }
      if (!n.endsWith('.bin')) continue;
      const key = n.slice(0, -4);
      try {
        const st = await fsp.stat(path.join(this.dir, n));
        entries.push({ key, size: st.size, used: st.mtimeMs });
        total += st.size;
      } catch {
        /* vanished */
      }
    }
    if (total <= maxBytes) return 0;
    entries.sort((a, b) => a.used - b.used);
    let evicted = 0;
    for (const e of entries) {
      if (total <= maxBytes) break;
      if (this.inflight.has(e.key)) continue;
      await fsp.rm(path.join(this.dir, `${e.key}.json`), { force: true });
      await fsp.rm(path.join(this.dir, `${e.key}.bin`), { force: true });
      total -= e.size;
      evicted++;
    }
    return evicted;
  }
}
