/** Per-image display width: prints at the chosen fraction of the column, same pixels, centred. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { findImages } from '@truppermd/markdown';
import { imageIdFromUrl } from '@truppermd/shared';
import { readDirectory } from '../../apps/server/src/domain/importer.ts';
import { BrowserPool } from '../../apps/server/src/render/browserPool.ts';
import { renderPdf } from '../../apps/server/src/render/pdf.ts';
import { SAMPLE_NAMES, makeCtx, sampleDir, type TestCtx } from '../helpers.ts';
import { loadPdf, paintedImages, contentBoxPt } from './pdfLint.ts';

let t: TestCtx;
let pool: BrowserPool;
let docId: string;
let imageId: string;

beforeAll(async () => {
  t = makeCtx();
  pool = new BrowserPool({ size: 1 });
  const { documents } = await t.ctx.importer.importBundle(await readDirectory(sampleDir(SAMPLE_NAMES[0]!)));
  docId = documents[0]!.id;
  imageId = imageIdFromUrl(findImages(t.ctx.docs.get(docId).markdown)[0]!.url)!;
});
afterAll(async () => {
  await pool?.close();
  t?.cleanup();
});

async function firstImageWidth() {
  const r = await renderPdf(t.ctx.exports.buildSnapshot(docId, 'A4'), { pool, rasters: t.ctx.rasters });
  const doc = await loadPdf(r.pdf);
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const imgs = await paintedImages(page);
    if (imgs.length) {
      const im = imgs[0]!;
      const box = contentBoxPt(page);
      return { w: im.rect.x1 - im.rect.x0, px: im.pxW, cx: (im.rect.x0 + im.rect.x1) / 2, boxCx: (box.x0 + box.x1) / 2, boxW: box.x1 - box.x0 };
    }
  }
  throw new Error('no image painted');
}

describe('image display width', () => {
  test('prints at the requested fraction of the content width, centred, never upscaled', async () => {
    const before = await firstImageWidth();
    const dto = t.ctx.images.get(imageId);
    t.ctx.images.saveEdits(imageId, { ...dto.edits, displayWidth: 0.5 }, dto.rev);
    const half = await firstImageWidth();
    expect(half.w).toBeLessThan(before.w);
    expect(half.w).toBeLessThanOrEqual(before.boxW * 0.5 + 1);
    expect(Math.abs(half.cx - half.boxCx)).toBeLessThan(2);
    // Pixels are unaffected by display width => the PDF raster does not get bigger than needed.
    expect(half.px).toBeLessThanOrEqual(before.px);
  });

  test('full width (1 or absent) is stored as absent', () => {
    const dto = t.ctx.images.get(imageId);
    t.ctx.images.saveEdits(imageId, { ...dto.edits, displayWidth: 1 }, dto.rev);
    expect('displayWidth' in t.ctx.images.get(imageId).edits).toBe(false);
  });

  test('out-of-range widths are rejected', () => {
    const dto = t.ctx.images.get(imageId);
    expect(() => t.ctx.images.saveEdits(imageId, { ...dto.edits, displayWidth: 0.05 }, dto.rev)).toThrow();
    expect(() => t.ctx.images.saveEdits(imageId, { ...dto.edits, displayWidth: 1.5 }, dto.rev)).toThrow();
  });
});
