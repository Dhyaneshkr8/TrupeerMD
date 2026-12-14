/**
 * Render every document twice in fresh browsers and compare PDF hashes:  npx tsx scripts/determinism.ts <dataDir>
 * Each render uses its own empty raster cache, so the image encoders run both times (a shared cache would
 * hide encoder drift). The data directory is opened read-mostly: its database is migrated if outdated.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../apps/server/src/config.ts';
import { createContext } from '../apps/server/src/context.ts';
import { RasterCache } from '../apps/server/src/render/baseRaster.ts';
import { BrowserPool } from '../apps/server/src/render/browserPool.ts';
import { renderPdf } from '../apps/server/src/render/pdf.ts';

const dataDir = process.argv[2];
if (!dataDir) {
  console.error('usage: npx tsx scripts/determinism.ts <dataDir>');
  process.exit(2);
}
const ctx = createContext(loadConfig({ dataDir }));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'truppermd-determinism-'));
let different = 0;
try {
  for (const d of ctx.docs.list()) {
    const snap = ctx.exports.buildSnapshot(d.id, 'A4');
    const hashes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const pool = new BrowserPool({ size: 1 });
      const rasters = new RasterCache(ctx.blobs, path.join(scratch, `${d.id}-${i}`));
      try {
        const r = await renderPdf(snap, { pool, rasters });
        hashes.push(crypto.createHash('sha256').update(r.pdf).digest('hex').slice(0, 16));
      } finally {
        await pool.close();
      }
    }
    const same = hashes[0] === hashes[1];
    if (!same) different++;
    console.log(d.title.slice(0, 30), hashes.join(' '), same ? 'IDENTICAL' : 'DIFFERENT');
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
  ctx.db.close();
}
process.exit(different ? 1 : 0);
