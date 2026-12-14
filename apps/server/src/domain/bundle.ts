import { Readable } from 'node:stream';
import sharp from 'sharp';
import yazl from 'yazl';
import { overlaySvg } from '@truppermd/annotations';
import { rewriteImageUrls } from '@truppermd/markdown';
import { imageIdFromUrl, type DocumentDto, type ImageEdits } from '@truppermd/shared';
import { RasterCache, type RasterSource } from '../render/baseRaster.ts';
import type { BlobStore } from '../storage/blobStore.ts';
import type { DocumentService } from './documents.ts';
import type { ImageRecord, ImageService } from './images.ts';

/** Output buffered ahead of a slow reader before the exporter pauses (backpressure). */
const ZIP_BUFFER_BYTES = 16 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** A filesystem-safe, human-readable slug for a title ("Q3 plan: draft/2" → "Q3 plan- draft-2"). */
export function fileSlug(title: string): string {
  const s = title
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .trim();
  // Cut by code point: slicing UTF-16 units can split an emoji and leave a lone surrogate.
  const cut = Array.from(s).slice(0, 80).join('').trim();
  return cut || 'document';
}

const hasOverlay = (e: ImageEdits) => e.annotations.some((a) => a.type !== 'redact');
const hasRedaction = (e: ImageEdits) => e.annotations.some((a) => a.type === 'redact');

/** File extension of the exported image, decided without rendering it (mirrors buildBaseRaster). */
function outputExt(rec: Pick<ImageRecord, 'mime' | 'hasAlpha'>, edits: ImageEdits): string {
  if (hasOverlay(edits)) return 'png';
  const native = EXT[rec.mime] ?? 'png';
  if (RasterCache.isIdentity(rec as RasterSource, edits)) return native;
  return rec.mime === 'image/jpeg' && !rec.hasAlpha && !hasRedaction(edits) ? 'jpg' : 'png';
}

interface Prepared {
  doc: DocumentDto;
  /** Markdown with `/api/images/<id>` rewritten to `images/<file>`. */
  markdown: string;
  images: { id: string; name: string; rec: ImageRecord; edits: ImageEdits }[];
}

/**
 * Portable exports. Images are the *shown* pixels — crop and redactions baked in, annotations
 * flattened on top — never the unredacted original, so a shared bundle cannot leak redacted data.
 * The layout is exactly what the importer reads, so export → import round-trips.
 */
export class BundleExporter {
  constructor(
    private readonly docs: DocumentService,
    private readonly images: ImageService,
    private readonly blobs: BlobStore,
    private readonly rasters: RasterCache,
  ) {}

  prepare(documentId: string): Prepared {
    const doc = this.docs.get(documentId);
    const byId = new Map<string, Prepared['images'][number]>();
    const markdown = rewriteImageUrls(doc.markdown, (url) => {
      const id = imageIdFromUrl(url);
      const rec = id ? this.images.findRecord(id) : null;
      if (!id || !rec) return null; // unknown/external: leave as written
      let entry = byId.get(id);
      if (!entry) {
        const edits = this.images.edits(id, rec.rev);
        entry = { id, rec, edits, name: `image-${byId.size + 1}.${outputExt(rec, edits)}` };
        byId.set(id, entry);
      }
      return `images/${entry.name}`;
    });
    return { doc, markdown, images: [...byId.values()] };
  }

  /** The image as shown (flattened). Falls back to the baked raster if annotation rendering fails. */
  async flatten(rec: ImageRecord, edits: ImageEdits): Promise<Buffer> {
    if (RasterCache.isIdentity(rec, edits)) return this.blobs.get(rec.blobSha);
    const base = await this.rasters.get(rec, edits);
    if (!hasOverlay(edits)) return base.data;
    try {
      const svg = overlaySvg(edits, rec.width, rec.height).replace('<svg ', `<svg width="${base.width}" height="${base.height}" `);
      return await sharp(base.data).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
    } catch {
      // Annotation rendering failed: ship the baked pixels, but as real PNG bytes (the entry is named .png).
      return sharp(base.data).png().toBuffer();
    }
  }

  markdownFile(documentId: string): { filename: string; text: string } {
    const { doc, markdown } = this.prepare(documentId);
    return { filename: `${fileSlug(doc.title)}.md`, text: markdown };
  }

  documentZip(documentId: string): { filename: string; stream: Readable } {
    const slug = fileSlug(this.docs.get(documentId).title);
    return { filename: `${slug}.zip`, stream: this.zipStream(async (zip, room) => void (await this.addDocument(zip, documentId, '', slug, room))) };
  }

  /** Every document, each in its own folder (the importer resolves images relative to the .md). */
  allZip(): { filename: string; stream: Readable } {
    const docs = this.docs.list();
    return {
      filename: 'truppermd-export.zip',
      stream: this.zipStream(async (zip, room) => {
        const used = new Set<string>();
        for (const d of docs) {
          let slug = fileSlug(d.title);
          for (let n = 2; used.has(slug.toLowerCase()); n++) slug = `${fileSlug(d.title)} ${n}`;
          used.add(slug.toLowerCase());
          await this.addDocument(zip, d.id, `${slug}/`, slug, room);
        }
      }),
    };
  }

  /**
   * Build the zip lazily while the client reads it: entries are added only when the output buffer has
   * room, so exporting hundreds of screenshots never holds them all in memory.
   */
  private zipStream(fill: (zip: yazl.ZipFile, room: () => Promise<void>) => Promise<void>): Readable {
    const zip = new yazl.ZipFile();
    const out = zip.outputStream as unknown as Readable;
    const room = async () => {
      while (!out.destroyed && out.readableLength > ZIP_BUFFER_BYTES) await new Promise((r) => setTimeout(r, 10));
    };
    fill(zip, room).then(
      () => zip.end(),
      (err) => out.destroy(err instanceof Error ? err : new Error(String(err))),
    );
    return out;
  }

  private async addDocument(zip: yazl.ZipFile, documentId: string, dir: string, slug: string, room: () => Promise<void>): Promise<void> {
    const { doc, markdown, images } = this.prepare(documentId);
    const mtime = new Date(doc.updatedAt);
    zip.addBuffer(Buffer.from(markdown, 'utf8'), `${dir}${slug}.md`, { mtime });
    for (const img of images) {
      await room();
      zip.addBuffer(await this.flatten(img.rec, img.edits), `${dir}images/${img.name}`, { mtime, compress: false });
    }
  }
}

