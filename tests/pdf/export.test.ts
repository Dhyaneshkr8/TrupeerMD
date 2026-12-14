/**
 * PDF lint suite (R8 no split / no orphan heading, R9 sharp images, R10 selectable text,
 * R11 annotation + crop placement, R12 determinism, redaction privacy, footer, page sizes).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Heading, InlineCode, Code, TableCell } from 'mdast';
import { visit } from 'unist-util-visit';
import { findImages, mdastToString, parseMarkdown } from '@truppermd/markdown';
import { imageIdFromUrl, visibleRect, type ImageEdits, type PageSize } from '@truppermd/shared';
import { readDirectory } from '../../apps/server/src/domain/importer.ts';
import { BrowserPool } from '../../apps/server/src/render/browserPool.ts';
import { renderPdf, type RenderResult } from '../../apps/server/src/render/pdf.ts';
import { SAMPLE_NAMES, makeCtx, sampleDir, type TestCtx } from '../helpers.ts';
import { contentBoxPt, imageData, loadPdf, paintedImages, rasterize, textLines, toCanvas, type PaintedImage } from './pdfLint.ts';

let t: TestCtx;
let pool: BrowserPool;
const docIds: Record<string, string> = {};
const ARTIFACTS = process.env.CLAUDE_JOB_DIR ? path.join(process.env.CLAUDE_JOB_DIR, 'tmp', 'tests-agent', 'pdf') : null;

beforeAll(async () => {
  t = makeCtx();
  pool = new BrowserPool({ size: 3 });
  for (const name of SAMPLE_NAMES) {
    const { documents, missing } = await t.ctx.importer.importBundle(await readDirectory(sampleDir(name)));
    expect(missing).toEqual([]);
    docIds[name] = documents[0]!.id;
  }
});
afterAll(async () => {
  await pool?.close();
  t?.cleanup();
});

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
async function render(docId: string, pageSize: PageSize = 'A4', p = pool): Promise<RenderResult> {
  const r = await renderPdf(t.ctx.exports.buildSnapshot(docId, pageSize), { pool: p, rasters: t.ctx.rasters });
  if (ARTIFACTS) {
    fs.mkdirSync(ARTIFACTS, { recursive: true });
    fs.writeFileSync(path.join(ARTIFACTS, `${t.ctx.docs.get(docId).title.slice(0, 20).replace(/\W+/g, '_')}-${pageSize}-${sha(r.pdf).slice(0, 8)}.pdf`), r.pdf);
  }
  return r;
}
const squash = (s: string) => s.replace(/\s+/g, '');

/**
 * Strings that must be extractable from the PDF: headings, inline code, first code lines (exact,
 * whitespace-insensitive) and table cells (word by word — cells wrap inside their column, so a
 * multi-line cell interleaves with its neighbours in reading order).
 */
function expectedStrings(markdown: string) {
  const tree = parseMarkdown(markdown);
  const headings: string[] = [];
  const exact = new Set<string>();
  const words = new Set<string>();
  visit(tree, 'heading', (n: Heading) => void headings.push(mdastToString(n)));
  visit(tree, 'tableCell', (n: TableCell) => {
    for (const w of mdastToString(n).split(/\s+|(?<=-)/)) words.add(w);
    return 'skip';
  });
  const inTable = new Set<InlineCode>();
  visit(tree, 'table', (tb) => visit(tb, 'inlineCode', (n: InlineCode) => void inTable.add(n)));
  visit(tree, 'inlineCode', (n: InlineCode) => void (inTable.has(n) ? undefined : exact.add(n.value)));
  visit(tree, 'code', (n: Code) => {
    for (const line of n.value.split('\n').filter((l) => l.trim()).slice(0, 4)) exact.add(line);
  });
  return { headings, exact: [...exact].filter((x) => squash(x).length >= 2), words: [...words].filter((x) => squash(x).length >= 1) };
}

interface PageInfo {
  n: number;
  view: number[];
  images: PaintedImage[];
  lines: Awaited<ReturnType<typeof textLines>>;
  box: ReturnType<typeof contentBoxPt>;
}
async function inspect(pdf: Buffer) {
  const doc = await loadPdf(pdf);
  const pages: PageInfo[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    pages.push({ n: i, view: page.view, images: await paintedImages(page), lines: await textLines(page), box: contentBoxPt(page) });
  }
  return { doc, pages };
}

const CASES = SAMPLE_NAMES.flatMap((name) => (['A4', 'Letter'] as const).map((size) => [name, size] as const));

describe.each(CASES)('%s (%s)', (name, size) => {
  let result: RenderResult;
  let info: Awaited<ReturnType<typeof inspect>>;
  let markdown: string;

  beforeAll(async () => {
    markdown = t.ctx.docs.get(docIds[name]!).markdown;
    result = await render(docIds[name]!, size);
    info = await inspect(result.pdf);
  });

  test('page size and count', () => {
    expect(info.pages.length).toBe(result.pageCount);
    expect(result.pageCount).toBeGreaterThan(0);
    const [w, h] = size === 'A4' ? [595, 842] : [612, 792];
    for (const p of info.pages) {
      expect(Math.round(p.view[2]!)).toBe(w);
      expect(Math.round(p.view[3]!)).toBe(h);
    }
    expect(result.warnings).toEqual([]);
  });

  test('footer: every page carries "i / n" and the title', () => {
    const n = info.pages.length;
    const title = t.ctx.docs.get(docIds[name]!).title;
    for (const p of info.pages) {
      const footer = p.lines.filter((l) => l.y < p.box.y0).map((l) => l.text).join(' ');
      expect(footer).toContain(`${p.n} / ${n}`);
      expect(squash(footer)).toContain(squash(title).slice(0, 30));
    }
  });

  test('R10: text is selectable (headings, inline code, table cells, code lines)', () => {
    const text = squash(info.pages.flatMap((p) => p.lines.filter((l) => l.y >= p.box.y0).map((l) => l.text)).join(''));
    const { headings, exact, words } = expectedStrings(markdown);
    expect(exact.length + headings.length).toBeGreaterThan(5);
    expect([...headings, ...exact].filter((s) => !text.includes(squash(s)))).toEqual([]);
    expect(words.filter((s) => !text.includes(squash(s)))).toEqual([]);
    // Ligature/contextual-alternate glyphs must not corrupt copied text.
    for (const s of [':=', '>=', '×']) if (markdown.includes(s)) expect(text).toContain(s);
  });

  test('R8: every screenshot is painted exactly once, whole, inside the content box', () => {
    const refs = findImages(markdown).filter((r) => imageIdFromUrl(r.url));
    const painted = info.pages.flatMap((p) => p.images.map((im) => ({ ...im, page: p })));
    expect(painted.length).toBe(refs.length);
    const TOL = 1; // pt: Chromium snaps layout to device pixels (0.75 pt)
    for (const im of painted) {
      const { box, view } = im.page;
      expect(im.rect.x0).toBeGreaterThanOrEqual(0);
      expect(im.rect.y0).toBeGreaterThanOrEqual(0);
      expect(im.rect.x1).toBeLessThanOrEqual(view[2]!);
      expect(im.rect.y1).toBeLessThanOrEqual(view[3]!);
      expect(im.rect.x0).toBeGreaterThanOrEqual(box.x0 - TOL);
      expect(im.rect.x1).toBeLessThanOrEqual(box.x1 + TOL);
      expect(im.rect.y0).toBeGreaterThanOrEqual(box.y0 - TOL);
      expect(im.rect.y1).toBeLessThanOrEqual(box.y1 + TOL);
      // Painted aspect ratio equals the raster's (no squashing).
      expect((im.rect.x1 - im.rect.x0) / (im.rect.y1 - im.rect.y0)).toBeCloseTo(im.pxW / im.pxH, 1);
    }
  });

  test('R8: no page ends with a heading', () => {
    const { headings } = expectedStrings(markdown);
    const hs = headings.map(squash);
    const offenders: string[] = [];
    for (const p of info.pages) {
      const content = p.lines.filter((l) => l.y >= p.box.y0 - 1);
      if (!content.length) continue;
      const lowestText = content[content.length - 1]!;
      const lowestImage = Math.min(...p.images.map((im) => im.rect.y0), Infinity);
      if (lowestImage < lowestText.y) continue; // a figure is the last thing on the page
      const isHeading = lowestText.size > 12 && hs.some((h) => h.includes(squash(lowestText.text)));
      if (isHeading) offenders.push(`page ${p.n}: "${lowestText.text}"`);
    }
    expect(offenders).toEqual([]);
  });

  test('R9: embedded rasters are ≥ 250 dpi at their printed size (or the full source width)', () => {
    const refs = findImages(markdown).map((r) => imageIdFromUrl(r.url)).filter((x): x is string => !!x);
    const visibleW = refs.map((id) => {
      const rec = t.ctx.images.record(id);
      return visibleRect(t.ctx.images.edits(id, rec.rev), rec.width, rec.height).w;
    });
    const painted = info.pages.flatMap((p) => p.images);
    painted.forEach((im, i) => {
      const dpi = im.pxW / ((im.rect.x1 - im.rect.x0) / 72);
      if (im.pxW !== visibleW[i]) expect(dpi).toBeGreaterThanOrEqual(250);
      expect(dpi).toBeLessThan(400); // and not wastefully oversized
    });
  });
});

describe('determinism (R12)', () => {
  test('same snapshot → identical bytes across warm and fresh browsers', async () => {
    const id = docIds['02-webhook-delivery-runbook']!;
    const a = await render(id);
    const b = await render(id);
    const fresh = new BrowserPool({ size: 1 });
    try {
      const c = await render(id, 'A4', fresh);
      expect(sha(b.pdf)).toBe(sha(a.pdf));
      expect(sha(c.pdf)).toBe(sha(a.pdf));
    } finally {
      await fresh.close();
    }
  });
});

describe('edited screenshots', () => {
  /** Where an image-space point lands on the canvas, given the painted rect and the crop. */
  const mapPoint = (im: PaintedImage, crop: { x: number; y: number; w: number; h: number }, pageH: number, scale: number) => {
    const c = toCanvas(im.rect, pageH, scale);
    return (x: number, y: number) => ({
      x: c.left + ((x - crop.x) / crop.w) * (c.right - c.left),
      y: c.top + ((y - crop.y) / crop.h) * (c.bottom - c.top),
    });
  };

  test('R11: annotation and crop land at the exact position', async () => {
    const id = docIds['01-sso-onboarding-guide']!;
    const doc = t.ctx.docs.get(id);
    const imgId = imageIdFromUrl(findImages(doc.markdown)[0]!.url)!;
    const rec = t.ctx.images.record(imgId);
    const crop = { x: 400, y: 300, w: 1600, h: 900 };
    const R = { x: 900, y: 600, w: 400, h: 200 };
    const edits: ImageEdits = {
      version: 2,
      crop,
      annotations: [{ id: 'mag', type: 'rect', x: R.x, y: R.y, w: R.w, h: R.h, stroke: '#FF00FF', strokeWidth: 2, fill: '#FF00FF' }],
    };
    t.ctx.images.saveEdits(imgId, edits, rec.rev);
    const r = await render(id);
    const pdf = await loadPdf(r.pdf);
    let found = false;
    for (let i = 1; i <= pdf.numPages && !found; i++) {
      const page = await pdf.getPage(i);
      const ims = await paintedImages(page);
      if (!ims.length) continue;
      const im = ims[0]!;
      found = true;
      // Crop: the embedded raster has the crop's aspect ratio.
      expect(im.pxW / im.pxH).toBeCloseTo(crop.w / crop.h, 2);
      const scale = 2;
      const ras = await rasterize(page, scale);
      const pageH = page.view[3]!;
      const map = mapPoint(im, crop, pageH, scale);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0;
      for (let y = 0; y < ras.height; y++) {
        for (let x = 0; x < ras.width; x++) {
          const k = (y * ras.width + x) * 4;
          if (ras.data[k]! > 230 && ras.data[k + 1]! < 40 && ras.data[k + 2]! > 230) {
            count++;
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          }
        }
      }
      expect(count).toBeGreaterThan(100);
      const tl = map(R.x, R.y);
      const br = map(R.x + R.w, R.y + R.h);
      const TOL = 3; // canvas px at scale 2 (≈1.5 pt); includes half the stroke
      expect(Math.abs(minX - tl.x)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(minY - tl.y)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(maxX + 1 - br.x)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(maxY + 1 - br.y)).toBeLessThanOrEqual(TOL);
      if (ARTIFACTS) fs.writeFileSync(path.join(ARTIFACTS, 'annotated-page.png'), ras.png());
    }
    expect(found).toBe(true);
  });

  test('redaction privacy: the embedded pixels under a pixelate redaction are destroyed', async () => {
    const id = docIds['03-checkout-visual-audit']!;
    const doc = t.ctx.docs.get(id);
    const ref = findImages(doc.markdown).find((x) => x.url && t.ctx.images.record(imageIdFromUrl(x.url)!).width === 2560)!;
    const imgId = imageIdFromUrl(ref.url)!;
    const rec = t.ctx.images.record(imgId);
    const R = { x: 600, y: 400, w: 1200, h: 500 };
    t.ctx.images.saveEdits(imgId, { version: 2, crop: null, annotations: [{ id: 'px', type: 'redact', mode: 'pixelate', strength: 2, ...R }] }, rec.rev);
    const r = await render(id);
    const pdf = await loadPdf(r.pdf);
    // Locate the billing screenshot (2560×1440 → embedded at 16:9).
    let checked = false;
    for (let i = 1; i <= pdf.numPages && !checked; i++) {
      const page = await pdf.getPage(i);
      for (const im of await paintedImages(page)) {
        if (Math.abs(im.pxW / im.pxH - 2560 / 1440) > 0.01) continue;
        checked = true;
        const emb = await imageData(page, im.name);
        const original = await sharp(await t.ctx.blobs.get(rec.blobSha))
          .resize(emb.width, emb.height, { fit: 'fill', kernel: 'lanczos3' })
          .removeAlpha()
          .raw()
          .toBuffer();
        const s = emb.width / 2560;
        const stats = (x0: number, y0: number, w: number, h: number) => {
          let diff = 0, sumE = 0, sumE2 = 0, sumO = 0, sumO2 = 0, n = 0;
          for (let y = Math.round(y0 * s); y < Math.round((y0 + h) * s); y++) {
            for (let x = Math.round(x0 * s); x < Math.round((x0 + w) * s); x++) {
              const ke = (y * emb.width + x) * emb.channels;
              const ko = (y * emb.width + x) * 3;
              const le = (emb.data[ke]! + emb.data[ke + 1]! + emb.data[ke + 2]!) / 3;
              const lo = (original[ko]! + original[ko + 1]! + original[ko + 2]!) / 3;
              diff += Math.abs(le - lo);
              sumE += le; sumE2 += le * le; sumO += lo; sumO2 += lo * lo; n++;
            }
          }
          const sd = (a: number, a2: number) => Math.sqrt(Math.max(0, a2 / n - (a / n) ** 2));
          return { diff: diff / n, sdE: sd(sumE, sumE2), sdO: sd(sumO, sumO2) };
        };
        // Inner part of the redaction (block edges excluded): detail is gone.
        const inside = stats(R.x + 20, R.y + 20, R.w - 40, R.h - 40);
        // Count local high-frequency detail: neighbouring-pixel differences inside vs original.
        const edge = (buf: ArrayLike<number>, ch: number) => {
          let e = 0;
          for (let y = Math.round((R.y + 20) * s); y < Math.round((R.y + R.h - 20) * s); y++) {
            for (let x = Math.round((R.x + 20) * s); x < Math.round((R.x + R.w - 20) * s) - 1; x++) {
              const k = (y * emb.width + x) * ch;
              e += Math.abs(buf[k]! - buf[k + ch]!);
            }
          }
          return e;
        };
        const edgesEmb = edge(emb.data, emb.channels);
        const edgesOrig = edge(original, 3);
        expect(edgesEmb).toBeLessThan(edgesOrig * 0.35);
        expect(inside.diff).toBeGreaterThan(3);
        // Outside the redaction the screenshot is intact.
        const outside = stats(50, 50, 400, 300);
        expect(outside.diff).toBeLessThan(2);
      }
    }
    expect(checked).toBe(true);
  });
});
