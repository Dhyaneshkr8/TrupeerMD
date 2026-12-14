import fs from 'node:fs';

/** Removes the throwaway data dir created by playwright.config.ts (never one the caller supplied). */
export default function globalTeardown() {
  const dir = process.env.E2E_DATA_DIR;
  if (process.env.E2E_DATA_DIR_OWNED === '1' && dir) fs.rmSync(dir, { recursive: true, force: true });
}
