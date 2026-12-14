import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'pdf',
          environment: 'node',
          include: ['tests/pdf/**/*.test.ts'],
          testTimeout: 180_000,
          hookTimeout: 180_000,
          // Each file launches its own Chromium; keep them sequential so timings are meaningful.
          fileParallelism: false,
        },
      },
    ],
  },
});
