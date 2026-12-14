import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * E2E (tests/e2e). The web server is the real production build + API with an embedded worker and a
 * throwaway data dir. Set E2E_BASE_URL to run against an already running instance instead.
 */
const PORT = Number(process.env.E2E_PORT ?? 3930);
const external = process.env.E2E_BASE_URL;

// The config is evaluated by the runner AND by every worker. Create the throwaway data dir once (in the
// runner, only when we start our own server) and share it through the environment; `globalTeardown` removes it.
if (!external && !process.env.E2E_DATA_DIR) {
  process.env.E2E_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'truppermd-e2e-'));
  process.env.E2E_DATA_DIR_OWNED = '1';
}
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export default defineConfig({
  testDir: 'tests/e2e',
  globalTeardown: './playwright.teardown.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    baseURL: external ?? `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: external
    ? undefined
    : {
        command: `npm run build && PORT=${PORT} HOST=127.0.0.1 DATA_DIR=${shellQuote(process.env.E2E_DATA_DIR!)} EMBEDDED_WORKER=true LOG_LEVEL=warn npx tsx apps/server/src/server.ts`,
        url: `http://127.0.0.1:${PORT}/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: 'ignore',
        stderr: 'pipe',
      },
});
