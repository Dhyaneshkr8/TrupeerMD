import fsp from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import { findImages, rewriteImageUrls } from '@truppermd/markdown';
import { imageUrl, MAX_MARKDOWN_BYTES, type DocumentDto } from '@truppermd/shared';
import type { DocumentService } from './documents.ts';
import { AppError, badRequest } from './errors.ts';
import type { ImageService } from './images.ts';
import type { VersionService } from './versions.ts';

export const ZIP_LIMITS = { maxEntries: 300, maxTotalBytes: 200 * 1024 * 1024, maxFileBytes: 50 * 1024 * 1024 };

/**
 * Decompressed-bytes allowance shared by every archive of ONE import request, so many small zips
 * cannot add up to a memory bomb that no single archive trips.
 */
export interface ZipBudget {
  remaining: number;
}
export const newZipBudget = (): ZipBudget => ({ remaining: ZIP_LIMITS.maxTotalBytes });

/** A bundle is a flat map of normalised POSIX relative paths to file contents. */
export type Bundle = Map<string, Buffer>;

/** Normalise a path inside a bundle; null for anything that escapes it (zip-slip) or is absolute. */
export function safeBundlePath(p: string): string | null {
  if (!p || p.includes('\0')) return null;
  const unix = p.replace(/\\/g, '/');
  if (unix.startsWith('/') || /^[a-zA-Z]:/.test(unix)) return null;
  const norm = path.posix.normalize(unix);
  if (norm === '..' || norm.startsWith('../') || norm === '.') return null;
  return norm;
}

export function readZip(buf: Buffer, budget: ZipBudget = newZipBudget()): Promise<Bundle> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return reject(badRequest('Not a valid ZIP archive'));
      const out: Bundle = new Map();
      let entries = 0;
      const fail = (e: Error) => {
        zip.close();
        reject(e);
      };
      zip.on('error', () => fail(badRequest('Corrupt ZIP archive')));
      zip.on('end', () => resolve(out));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (++entries > ZIP_LIMITS.maxEntries) return fail(badRequest('ZIP has too many files'));
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        const name = safeBundlePath(entry.fileName);
        // Skip macOS metadata and anything outside the archive root.
        if (!name || name.startsWith('__MACOSX/') || path.posix.basename(name).startsWith('.')) return zip.readEntry();
        if (entry.uncompressedSize > ZIP_LIMITS.maxFileBytes) return fail(badRequest(`${name} is too large`));
        budget.remaining -= entry.uncompressedSize;
        if (budget.remaining < 0) return fail(badRequest('ZIP is too large when extracted'));
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return fail(badRequest('Corrupt ZIP entry'));
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('data', (c: Buffer) => {
            size += c.length;
            if (size > ZIP_LIMITS.maxFileBytes) {
              stream.destroy();
              fail(badRequest(`${name} is too large`));
              return;
            }
            chunks.push(c);
          });
          stream.on('error', () => fail(badRequest('Corrupt ZIP entry')));
          stream.on('end', () => {
            out.set(name, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

export async function readDirectory(root: string): Promise<Bundle> {
  const out: Bundle = new Map();
  async function walk(dir: string) {
    for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(abs);
      else if (ent.isFile()) {
        const rel = safeBundlePath(path.relative(root, abs));
        if (rel) out.set(rel, await fsp.readFile(abs));
      }
    }
  }
  await walk(root);
  return out;
}

const isMarkdown = (p: string) => /\.(md|markdown)$/i.test(p);
const isRemote = (url: string) => /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');

export interface ImportResult {
  documents: DocumentDto[];
  missing: string[];
}

export class Importer {
  constructor(
    private readonly docs: DocumentService,
    private readonly images: ImageService,
    private readonly versions: VersionService,
  ) {}

  /**
   * Import every markdown file in a bundle. Relative image references are resolved against the
   * markdown file's folder, uploaded as images, and rewritten to server URLs. Everything else
   * (remote URLs, missing files) is left as written and reported.
   */
  async importBundle(bundle: Bundle): Promise<ImportResult> {
    const mdFiles = [...bundle.keys()].filter(isMarkdown).sort();
    if (mdFiles.length === 0) throw badRequest('No markdown file found');
    const documents: DocumentDto[] = [];
    const missing: string[] = [];
    for (const file of mdFiles) {
      const buf = bundle.get(file)!;
      if (buf.byteLength > MAX_MARKDOWN_BYTES) throw new AppError(413, 'too_large', `${file} is too large`);
      const markdown = buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      documents.push(await this.importMarkdown(markdown, path.posix.dirname(file), bundle, missing));
    }
    return { documents, missing };
  }

  async importMarkdown(markdown: string, baseDir: string, bundle: Bundle, missing: string[] = []): Promise<DocumentDto> {
    const doc = this.docs.create('');
    const mapping = new Map<string, string>();
    for (const ref of findImages(markdown)) {
      if (mapping.has(ref.url) || isRemote(ref.url) || ref.url.startsWith('/api/')) continue;
      let decoded = ref.url;
      try {
        decoded = decodeURI(ref.url);
      } catch {
        /* keep raw */
      }
      const rel = safeBundlePath(path.posix.join(baseDir, decoded.split(/[?#]/)[0]!));
      const data = rel ? bundle.get(rel) : undefined;
      if (!data) {
        missing.push(ref.url);
        continue;
      }
      try {
        const img = await this.images.ingest(doc.id, data);
        mapping.set(ref.url, imageUrl(img.id));
      } catch (e) {
        // Only an unusable image is "missing"; a database or disk failure must surface, not hide.
        if (!(e instanceof AppError)) throw e;
        missing.push(ref.url);
      }
    }
    const rewritten = rewriteImageUrls(markdown, (url) => mapping.get(url) ?? null);
    this.docs.write(doc.id, rewritten, 1);
    const saved = this.docs.get(doc.id);
    this.versions.snapshot(doc.id, 'import', { doc: saved, description: 'Imported' });
    return saved;
  }
}
