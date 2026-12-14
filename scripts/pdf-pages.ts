/**
 * Render PDF pages to PNG for visual review:  npx tsx scripts/pdf-pages.ts <file.pdf> <outDir> [scale]
 * Also prints per-page text so selectable text can be checked.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const [file, outDir, scaleArg] = process.argv.slice(2);
if (!file || !outDir) {
  console.error('usage: tsx scripts/pdf-pages.ts <file.pdf> <outDir> [scale]');
  process.exit(1);
}
const scale = Number(scaleArg ?? 1);
fs.mkdirSync(outDir, { recursive: true });
const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false }).promise;
for (let i = 1; i <= doc.numPages; i++) {
  const page = await doc.getPage(i);
  const vp = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  await page.render({ canvas: canvas as never, canvasContext: canvas.getContext('2d') as never, viewport: vp }).promise;
  fs.writeFileSync(path.join(outDir, `page-${String(i).padStart(2, '0')}.png`), canvas.toBuffer('image/png'));
  const text = await page.getTextContent();
  const s = text.items.map((t) => ('str' in t ? t.str : '')).join(' ');
  console.log(`--- page ${i}: ${s.slice(0, 160)}`);
}
