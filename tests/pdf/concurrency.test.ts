/**
 * R13/R14: 12 concurrent exports through the real durable queue + worker loop, while the
 * editor keeps saving. NOTE: here the worker runs IN-PROCESS (same event loop as the API), which is
 * the worst case — production runs it in a supervised child process (see scripts/loadtest.ts).
 */
import { performance } from 'node:perf_hooks';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ExportJobDto } from '@truppermd/shared';
import { buildApp } from '../../apps/server/src/app.ts';
import { readDirectory } from '../../apps/server/src/domain/importer.ts';
import { startWorkerLoop, type WorkerLoop } from '../../apps/server/src/worker/loop.ts';
import { SAMPLE_NAMES, makeCtx, sampleDir, type TestCtx } from '../helpers.ts';
import { loadPdf } from './pdfLint.ts';

let t: TestCtx;
let app: FastifyInstance;
let loop: WorkerLoop;
const log = { info: () => undefined, error: (o: object, m?: string) => console.error(m, o) };

beforeAll(async () => {
  t = makeCtx({}, false); // file-backed SQLite (WAL), like production
  app = await buildApp(t.ctx, { onEnqueue: () => loop?.poke() });
});
afterAll(async () => {
  await loop?.stop();
  await app?.close();
  t?.cleanup();
});

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};

test('12 concurrent distinct exports (+12 duplicates) all succeed while saves stay fast', async () => {
  const docIds: string[] = [];
  for (let round = 0; round < 4; round++) {
    for (const name of SAMPLE_NAMES) {
      const { documents } = await t.ctx.importer.importBundle(await readDirectory(sampleDir(name)));
      docIds.push(documents[0]!.id);
    }
  }
  expect(docIds).toHaveLength(12);
  const editDoc = t.ctx.docs.create('# Live editing\n\nStart.\n');

  const concurrency = t.ctx.config.exportConcurrency;
  loop = startWorkerLoop(t.ctx, log, { concurrency, pollMs: 100 });
  const started = performance.now();
  const reqs = await Promise.all(
    [...docIds, ...docIds].map((id) => app.inject({ method: 'POST', url: `/api/documents/${id}/exports`, payload: { pageSize: 'A4' } })),
  );
  expect(reqs.every((r) => r.statusCode === 202)).toBe(true);
  const jobs = reqs.map((r) => JSON.parse(r.body) as ExportJobDto);
  const unique = [...new Set(jobs.map((j) => j.id))];
  expect(unique).toHaveLength(12); // duplicates deduped onto the same jobs

  // Editor keeps typing: sequential saves every ~50 ms while exports run.
  const lat: number[] = [];
  let rev = editDoc.rev;
  let overlapped = 0;
  let text = 'Start.';
  for (let i = 0; i < 50; i++) {
    text += ` word${i}`;
    const t0 = performance.now();
    const r = await app.inject({ method: 'PUT', url: `/api/documents/${editDoc.id}`, payload: { markdown: `# Live editing\n\n${text}\n`, baseRev: rev } });
    lat.push(performance.now() - t0);
    expect(r.statusCode).toBe(200);
    rev = (JSON.parse(r.body) as { rev: number }).rev;
    if (t.ctx.exports.activeCount() > 0) overlapped++;
    await new Promise((res) => setTimeout(res, 50));
  }

  // Wait for every export.
  const deadline = Date.now() + 170_000;
  let final: ExportJobDto[] = [];
  for (;;) {
    final = unique.map((id) => t.ctx.exports.get(id));
    if (final.every((j) => j.status === 'succeeded' || j.status === 'failed')) break;
    if (Date.now() > deadline) throw new Error(`timed out: ${final.map((j) => j.status).join(',')}`);
    await new Promise((res) => setTimeout(res, 250));
  }
  const totalMs = performance.now() - started;
  expect(final.filter((j) => j.status !== 'succeeded').map((j) => `${j.id}: ${j.error}`)).toEqual([]);
  for (const j of final) {
    expect(j.pageCount).toBeGreaterThan(0);
    const file = await app.inject(j.downloadUrl!);
    expect(file.statusCode).toBe(200);
    expect((await loadPdf(file.rawPayload)).numPages).toBe(j.pageCount);
  }
  const summary = {
    concurrency,
    exports: final.length,
    totalSeconds: +(totalMs / 1000).toFixed(1),
    savesDuringExports: overlapped,
    saveP50: +pct(lat, 50).toFixed(1),
    saveP95: +pct(lat, 95).toFixed(1),
    saveMax: +Math.max(...lat).toFixed(1),
  };
  expect(overlapped).toBeGreaterThan(10);
  expect(summary.saveP95).toBeLessThan(150);
});
