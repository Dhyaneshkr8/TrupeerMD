import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { loadConfig, REPO_ROOT, type Config } from '../apps/server/src/config.ts';
import { createContext, type AppContext } from '../apps/server/src/context.ts';

export const SAMPLES_DIR = path.join(REPO_ROOT, 'samples');
export const SAMPLE_NAMES = ['01-sso-onboarding-guide', '02-webhook-delivery-runbook', '03-checkout-visual-audit'] as const;
export const sampleDir = (name: string) => path.join(SAMPLES_DIR, name);
export const sampleMarkdown = (name: string) => fs.readFileSync(path.join(sampleDir(name), 'document.md'), 'utf8');
export const sampleImage = (name: string, file: string) => fs.readFileSync(path.join(sampleDir(name), 'images', file));

export function tmpDir(prefix = 'truppermd-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface TestCtx {
  ctx: AppContext;
  dir: string;
  cleanup: () => void;
}

/** Context with a temp data dir. `memory` (default true) keeps SQLite in memory. */
export function makeCtx(overrides: Partial<Config> = {}, memory = true): TestCtx {
  const dir = tmpDir();
  const ctx = createContext(
    loadConfig({ dataDir: dir, seedSamples: false, webDist: path.join(dir, 'no-web'), ...overrides }),
    { memory },
  );
  return {
    ctx,
    dir,
    cleanup: () => {
      try {
        ctx.db.close();
      } catch {
        /* already closed */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function solidPng(w: number, h: number, rgba: { r: number; g: number; b: number; alpha?: number } = { r: 200, g: 210, b: 220 }) {
  return sharp({ create: { width: w, height: h, channels: 4, background: { alpha: 1, ...rgba } } }).png().toBuffer();
}

/** Noisy RGB image (deterministic) — useful to check that redaction actually destroys detail. */
export async function noisePng(w: number, h: number, seed = 1): Promise<Buffer> {
  const px = Buffer.alloc(w * h * 3);
  let s = seed >>> 0;
  for (let i = 0; i < px.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    px[i] = s >>> 24;
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

/** Minimal STORE-only zip writer (no deps) so tests can craft hostile archives. */
export function makeZip(entries: { name: string; data: Buffer | string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // utf-8 names
    lh.writeUInt16LE(0, 8); // store
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Build a multipart/form-data body for fastify.inject. */
export function multipart(files: { field?: string; filename: string; contentType?: string; data: Buffer | string }[]) {
  const boundary = `----truppermd${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field ?? 'file'}"; filename="${f.filename}"\r\n` +
          `Content-Type: ${f.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ),
      Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data),
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** Fixed timestamps relative to now, as ISO strings. */
export const isoAgo = (ms: number, now = Date.now()) => new Date(now - ms).toISOString();
