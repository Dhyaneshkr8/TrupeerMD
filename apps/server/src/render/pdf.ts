import fs from 'node:fs';
import path from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, type PDFObject } from 'pdf-lib';
import { DOC_FONTS } from '@truppermd/doc-style';
import { printFigureBox, printRasterWidth, visibleRect, type ExportWarning } from '@truppermd/shared';
import { PermanentError } from '../domain/errors.ts';
import { snapshotHash, type ExportSnapshot } from '../domain/exports.ts';
import { mapLimit } from '../util/concurrency.ts';
import type { RasterCache, Raster } from './baseRaster.ts';
import type { BrowserPool } from './browserPool.ts';
import { printCss } from './printCss.ts';
import { buildPrintHtml, type PrintFigure } from './printHtml.ts';

/** Fake, never-resolvable origin. Every request is served from memory or aborted (no network, no SSRF). */
const ORIGIN = 'http://truppermd.print';
const RENDER_TIMEOUT_MS = 120_000;
/** Rasters built at once: enough to overlap sharp's threadpool, small enough to bound memory. */
const RASTER_PARALLELISM = 3;

const FONT_FILES = new Map(DOC_FONTS.map((f) => [path.basename(f.file), f.file]));
const fontCache = new Map<string, Buffer>();
const fontBytes = (name: string): Buffer | null => {
  const file = FONT_FILES.get(name);
  if (!file) return null;
  let b = fontCache.get(name);
  if (!b) fontCache.set(name, (b = fs.readFileSync(file)));
  return b;
};

export interface RenderResult {
  pdf: Buffer;
  pageCount: number;
  warnings: ExportWarning[];
}

export interface RenderDeps {
  pool: BrowserPool;
  rasters: RasterCache;
}

/** Prepare print HTML and the exact rasters it references (300 dpi at printed size). */
async function preparePrint(snapshot: ExportSnapshot, rasters: RasterCache) {
  const figures = new Map<string, PrintFigure>();
  const files = new Map<string, Raster>();
  await mapLimit(Object.entries(snapshot.images), RASTER_PARALLELISM, async ([id, img]) => {
    const vis = visibleRect(img.edits, img.width, img.height);
    const box = printFigureBox(vis.w, vis.h, snapshot.pageSize, img.edits.displayWidth);
    const rw = printRasterWidth(box.width, vis.w);
    const raster = await rasters.get(img, img.edits, rw < vis.w ? rw : undefined);
    const ext = raster.mime === 'image/png' ? 'png' : 'jpg';
    const name = `${id}-${img.rev}.${ext}`;
    files.set(name, raster);
    figures.set(id, {
      src: `${ORIGIN}/raster/${name}`,
      width: box.width,
      height: box.height,
      imgW: img.width,
      imgH: img.height,
      edits: img.edits,
      hasAlpha: img.hasAlpha,
    });
  });
  const css = printCss({ pageSize: snapshot.pageSize, title: snapshot.title, fontBaseUrl: `${ORIGIN}/fonts` });
  const { html, warnings } = buildPrintHtml({
    title: snapshot.title,
    markdown: snapshot.markdown,
    pageSize: snapshot.pageSize,
    css,
    figure: (id) => figures.get(id) ?? null,
  });
  return { html, warnings, files };
}

/** decodeURIComponent that answers "no such asset" instead of throwing on malformed escapes. */
const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
};

export async function renderPdf(snapshot: ExportSnapshot, deps: RenderDeps, signal?: AbortSignal): Promise<RenderResult> {
  const { html, warnings, files } = await preparePrint(snapshot, deps.rasters);
  const raw = await deps.pool.withPage(async (page) => {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
      if (url.pathname === '/')
        // Documents are data: no script may ever run in the print page, whatever the markdown contains.
        return route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          headers: { 'Content-Security-Policy': "script-src 'none'; object-src 'none'; base-uri 'none'" },
          body: html,
        });
      if (url.pathname.startsWith('/fonts/')) {
        const b = fontBytes(safeDecode(url.pathname.slice('/fonts/'.length)));
        return b ? route.fulfill({ status: 200, contentType: 'font/woff2', body: b }) : route.abort();
      }
      if (url.pathname.startsWith('/raster/')) {
        const r = files.get(safeDecode(url.pathname.slice('/raster/'.length)));
        return r ? route.fulfill({ status: 200, contentType: r.mime, body: r.data }) : route.abort();
      }
      return route.abort();
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode().catch(() => undefined)));
    });
    return page
      .pdf({
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: false,
        tagged: true,
        outline: true,
        ...(snapshot.pages ? { pageRanges: snapshot.pages } : {}),
      })
      .catch((e: unknown) => {
        if (snapshot.pages && /page range/i.test(String(e))) {
          throw new PermanentError(`Page range “${snapshot.pages}” is outside this document`);
        }
        throw e;
      });
  }, RENDER_TIMEOUT_MS, signal);
  const { pdf, pageCount } = await normalizePdf(Buffer.from(raw), snapshot);
  return { pdf, pageCount, warnings };
}

const TEXT_KEYS = new Set(['/Title', '/T', '/Alt', '/ActualText', '/Contents', '/Subject', '/Author', '/Keywords']);

/** Rewrite every string value in the object graph (used to renumber tagged-PDF struct ids). */
function mapStrings(obj: PDFObject, fn: (s: string) => string | null): PDFObject | null {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    const next = fn(obj.decodeText());
    if (next === null) return null;
    return obj instanceof PDFString ? PDFString.of(next) : PDFHexString.fromText(next);
  }
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) {
      // Only structural ids are rewritten: a heading/alt text that happens to read "node12" must survive.
      if (TEXT_KEYS.has(k.asString())) continue;
      const r = mapStrings(v, fn);
      if (r) obj.set(k, r);
    }
  } else if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const r = mapStrings(obj.get(i), fn);
      if (r) obj.set(i, r);
    }
  }
  return null;
}

/**
 * Make output a pure function of the snapshot: fixed dates (document creation time), no XMP
 * (carries timestamps/UUIDs), dense struct-element ids (Chromium numbers them from a
 * process-global counter) and a trailer /ID derived from the snapshot.
 */
async function normalizePdf(raw: Buffer, snapshot: ExportSnapshot): Promise<{ pdf: Buffer; pageCount: number }> {
  const doc = await PDFDocument.load(raw, { updateMetadata: false });
  const when = new Date(snapshot.createdAt);
  doc.setTitle(snapshot.title || 'Untitled', { showInWindowTitleBar: true });
  doc.setAuthor('trupperMD');
  doc.setCreator('trupperMD');
  doc.setProducer('trupperMD (Chromium print)');
  doc.setCreationDate(when);
  doc.setModificationDate(when);
  doc.catalog.delete(PDFName.of('Metadata'));

  const ids = new Set<number>();
  const re = /^node(\d+)$/;
  const objects = doc.context.enumerateIndirectObjects();
  for (const [, obj] of objects) {
    mapStrings(obj, (s) => {
      const m = re.exec(s);
      if (m) ids.add(Number(m[1]));
      return null;
    });
  }
  if (ids.size) {
    const sorted = [...ids].sort((a, b) => a - b);
    const dense = new Map(sorted.map((n, i) => [n, `node${String(i + 1).padStart(8, '0')}`]));
    for (const [, obj] of objects) {
      mapStrings(obj, (s) => {
        const m = re.exec(s);
        return m ? (dense.get(Number(m[1])) ?? null) : null;
      });
    }
  }
  const idHex = snapshotHash(snapshot).slice(0, 32);
  const id = PDFHexString.of(idHex);
  doc.context.trailerInfo.ID = doc.context.obj([id, id]);
  const bytes = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  return { pdf: Buffer.from(bytes), pageCount: doc.getPageCount() };
}
