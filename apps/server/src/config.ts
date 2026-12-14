import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(here, '..');
export const REPO_ROOT = path.resolve(SERVER_ROOT, '../..');

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}=${raw} (expected integer ${min}..${max})`);
  }
  return n;
}

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  isProd: boolean;
  exportConcurrency: number;
  /** true: worker loop runs inside the API process; false: supervised child process. */
  embeddedWorker: boolean;
  maxQueuedExports: number;
  /** Upper bound for the on-disk raster cache (LRU-evicted). */
  rasterCacheBytes: number;
  /** Finished exports older than this are deleted. */
  exportRetentionMs: number;
  webDist: string;
  samplesDir: string;
  seedSamples: boolean;
  logLevel: string;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const cpus = os.availableParallelism?.() ?? os.cpus().length;
  return {
    port: int('PORT', 3000, 0, 65535),
    host: process.env.HOST ?? '127.0.0.1',
    dataDir: path.resolve(process.env.DATA_DIR ?? path.join(REPO_ROOT, 'data')),
    isProd: process.env.NODE_ENV === 'production',
    exportConcurrency: int('EXPORT_CONCURRENCY', Math.max(2, Math.min(4, Math.floor(cpus / 2))), 1, 16),
    embeddedWorker: process.env.EMBEDDED_WORKER === 'true',
    maxQueuedExports: int('MAX_QUEUED_EXPORTS', 200, 1, 10_000),
    rasterCacheBytes: int('RASTER_CACHE_MB', 512, 8, 1_000_000) * 1024 * 1024,
    exportRetentionMs: int('EXPORT_RETENTION_DAYS', 7, 1, 3650) * 24 * 3600_000,
    webDist: path.join(REPO_ROOT, 'apps/web/dist'),
    samplesDir: path.join(REPO_ROOT, 'samples'),
    seedSamples: process.env.SEED_SAMPLES !== 'false',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    ...overrides,
  };
}
