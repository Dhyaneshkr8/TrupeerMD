/** Export page range: subset of pages, footer numbering, determinism, out-of-range behaviour. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { normalizePageRange } from '@truppermd/shared';
import { readDirectory } from '../../apps/server/src/domain/importer.ts';
import { BrowserPool } from '../../apps/server/src/render/browserPool.ts';
import { renderPdf } from '../../apps/server/src/render/pdf.ts';
import { SAMPLE_NAMES, makeCtx, sampleDir, type TestCtx } from '../helpers.ts';
import { loadPdf, textLines, contentBoxPt } from './pdfLint.ts';

let t: TestCtx;
let pool: BrowserPool;
let docId: string;

beforeAll(async () => {
  t = makeCtx();
  pool = new BrowserPool({ size: 1 });
  const name = SAMPLE_NAMES[0]!;
  const { documents } = await t.ctx.importer.importBundle(await readDirectory(sampleDir(name)));
  docId = documents[0]!.id;
});
afterAll(async () => {
  await pool?.close();
  t?.cleanup();
});

const render = (pages?: string | null) =>
  renderPdf(t.ctx.exports.buildSnapshot(docId, 'A4', undefined, pages), { pool, rasters: t.ctx.rasters });

describe('normalizePageRange', () => {
  test('canonicalises and rejects bad input', () => {
    expect(normalizePageRange(' 1 - 3 , 5,7-7 ')).toBe('1-3,5,7');
    expect(normalizePageRange('  ')).toBeNull();
    for (const bad of ['0', '3-1', 'a', '1-', '-2', '1,,2', '1.5', '99999999']) {
      expect(() => normalizePageRange(bad)).toThrow();
    }
  });
});

describe('export page range', () => {
  test('renders only the requested pages, keeps real page numbers, deterministic', async () => {
    const full = await render();
    expect(full.pageCount).toBeGreaterThan(2);
    const part = await render('2');
    expect(part.pageCount).toBe(1);
    const again = await render('2');
    expect(again.pdf.equals(part.pdf)).toBe(true);

    const doc = await loadPdf(part.pdf);
    const page = await doc.getPage(1);
    const box = contentBoxPt(page);
    const footer = (await textLines(page)).filter((l) => l.y < box.y0).map((l) => l.text).join(' ');
    // Footer numbering is reported so a reader can tell it is page 2 of the original.
    expect(footer).toMatch(new RegExp(`\\b2 / ${full.pageCount}\\b`));
  });

  test('a range that overshoots the document keeps the pages that exist', async () => {
    const full = await render();
    const r = await render(`${full.pageCount},${full.pageCount + 5}`);
    expect(r.pageCount).toBe(1);
  });

  test('a range entirely beyond the document fails with a clear error', async () => {
    const full = await render();
    await expect(render(`${full.pageCount + 3}`)).rejects.toThrow(/outside this document/);
  });
});
