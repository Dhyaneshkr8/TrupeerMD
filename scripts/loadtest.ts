/**
 * Load test (R13/R14): real server + out-of-process export worker.
 *
 *   npm run loadtest                         # 20 distinct + 20 duplicate exports
 *   EXPORTS=12 DUPLICATES=0 npm run loadtest # smaller run
 *
 * Starts the server on a free port with a temp DATA_DIR (samples seeded), makes EXPORTS distinct
 * documents (copies of the samples), fires all export requests at once, keeps saving a document
 * every 100 ms while measuring latency, waits for every export, prints a report, and exits non-zero
 * if any export failed, any request returned 5xx, or save p95 exceeded SAVE_P95_BUDGET_MS (200).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPORTS = Number(process.env.EXPORTS ?? 20);
const DUPLICATES = Number(process.env.DUPLICATES ?? EXPORTS);
const SAVE_P95_BUDGET_MS = Number(process.env.SAVE_P95_BUDGET_MS ?? 200);
const SAVE_INTERVAL_MS = 100;
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 300_000);

interface Job {
  id: string;
  documentId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  pageCount: number | null;
  bytes: number | null;
  createdAt: string;
  finishedAt: string | null;
  error: string | null;
  attempts: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

let server: ChildProcess | null = null;
let dataDir = '';
let serverLog = '';

async function stopServer() {
  const s = server;
  server = null;
  if (s?.pid && s.exitCode === null) {
    const exited = new Promise<void>((r) => s.once('exit', () => r()));
    try {
      process.kill(-s.pid, 'SIGTERM'); // whole group: npx → tsx → node → worker
    } catch {
      /* gone */
    }
    await Promise.race([exited, sleep(15_000)]);
    try {
      process.kill(-s.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
}

async function main() {
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'truppermd-load-'));
  const base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, LOG_LEVEL: 'warn', SEED_SAMPLES: 'true' };
  delete env.EMBEDDED_WORKER; // default: supervised out-of-process worker
  if (env.MAX_QUEUED_EXPORTS === undefined) env.MAX_QUEUED_EXPORTS = '200';
  server = spawn('npx', ['tsx', 'apps/server/src/server.ts'], { cwd: ROOT, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));

  // Wait for the API and the worker.
  const ready = Date.now() + 60_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`server exited early:\n${serverLog}`);
    try {
      const h = (await (await fetch(`${base}/health`)).json()) as { worker: string };
      if (h.worker === 'up') break;
    } catch {
      /* not yet */
    }
    if (Date.now() > ready) throw new Error(`server not ready in 60s:\n${serverLog}`);
    await sleep(250);
  }

  const http = async <T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T; ms: number }> => {
    const t0 = performance.now();
    const r = await fetch(base + url, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const ms = performance.now() - t0;
    return { status: r.status, body: (text ? JSON.parse(text) : null) as T, ms };
  };

  const seeded = (await http<{ id: string; title: string }[]>('GET', '/api/documents')).body;
  if (seeded.length < 3) throw new Error(`expected 3 seeded samples, got ${seeded.length}`);
  const docs: { id: string; title: string }[] = [];
  for (let i = 0; i < EXPORTS; i++) {
    const src = seeded[i % seeded.length]!;
    const r = await http<{ id: string; title: string }>('POST', `/api/documents/${src.id}/copy`, {});
    if (r.status !== 201) throw new Error(`copy failed: ${r.status}`);
    docs.push(r.body);
  }
  const editDoc = (await http<{ id: string; rev: number }>('POST', '/api/documents', { markdown: '# Load test editing\n\nStart.\n' })).body;

  let fiveXX = 0;
  const started = performance.now();
  const targets = [...docs, ...docs.slice(0, DUPLICATES)];
  const requested = await Promise.all(targets.map((d) => http<Job>('POST', `/api/documents/${d.id}/exports`, { pageSize: 'A4' })));
  const requestMs = requested.map((r) => r.ms);
  for (const r of requested) {
    if (r.status >= 500) fiveXX++;
    if (r.status !== 202) throw new Error(`export request failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
  const jobIds = [...new Set(requested.map((r) => r.body.id))];

  // Editor probe: sequential saves every 100 ms until every export is done.
  const saveLat: number[] = [];
  let rev = editDoc.rev;
  let text = 'Start.';
  let done = false;
  const saver = (async () => {
    let i = 0;
    while (!done) {
      const tick = performance.now();
      text += ` w${i++}`;
      const r = await http<{ rev: number }>('PUT', `/api/documents/${editDoc.id}`, { markdown: `# Load test editing\n\n${text}\n`, baseRev: rev });
      if (r.status >= 500) fiveXX++;
      if (r.status === 200) rev = r.body.rev;
      saveLat.push(r.ms);
      await sleep(Math.max(0, SAVE_INTERVAL_MS - (performance.now() - tick)));
    }
  })();

  let jobs: Job[] = [];
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    jobs = await Promise.all(
      jobIds.map(async (id) => {
        const r = await http<Job>('GET', `/api/exports/${id}`);
        if (r.status >= 500) fiveXX++;
        return r.body;
      }),
    );
    if (jobs.every((j) => j.status === 'succeeded' || j.status === 'failed')) break;
    if (Date.now() > deadline) break;
    await sleep(500);
  }
  const wallS = (performance.now() - started) / 1000;
  done = true;
  await saver;

  // Download every PDF once (also checks the file route under load).
  const sizes = await Promise.all(
    jobs.filter((j) => j.status === 'succeeded').map(async (j) => {
      const r = await fetch(`${base}/api/exports/${j.id}/file`);
      if (r.status >= 500) fiveXX++;
      return (await r.arrayBuffer()).byteLength;
    }),
  );

  const titleOf = new Map(docs.map((d) => [d.id, d.title]));
  console.log(`\ntrupperMD load test — ${EXPORTS} distinct + ${DUPLICATES} duplicate export requests, out-of-process worker, ${os.availableParallelism()} CPUs\n`);
  const rows = jobs.map((j, i) => ({
    '#': i + 1,
    document: (titleOf.get(j.documentId) ?? j.documentId).slice(0, 34),
    status: j.status,
    attempts: j.attempts,
    pages: j.pageCount ?? '-',
    kB: j.bytes ? Math.round(j.bytes / 1024) : '-',
    'seconds (queued→done)': j.finishedAt ? ((Date.parse(j.finishedAt) - Date.parse(j.createdAt)) / 1000).toFixed(1) : '-',
    error: j.error ?? '',
  }));
  console.table(rows);
  const durations = jobs.filter((j) => j.finishedAt).map((j) => (Date.parse(j.finishedAt!) - Date.parse(j.createdAt)) / 1000);
  const summary = {
    'export jobs (unique)': jobIds.length,
    'export requests': targets.length,
    succeeded: jobs.filter((j) => j.status === 'succeeded').length,
    failed: jobs.filter((j) => j.status !== 'succeeded').length,
    'wall time (s)': +wallS.toFixed(1),
    'export p50 / max (s)': `${pct(durations, 50).toFixed(1)} / ${(durations.length ? Math.max(...durations) : 0).toFixed(1)}`,
    'request p95 (ms)': +pct(requestMs, 95).toFixed(1),
    'PDFs downloaded': sizes.length,
    'saves during exports': saveLat.length,
    'save p50 (ms)': +pct(saveLat, 50).toFixed(1),
    'save p95 (ms)': +pct(saveLat, 95).toFixed(1),
    'save max (ms)': saveLat.length ? +Math.max(...saveLat).toFixed(1) : 0,
    '5xx responses': fiveXX,
  };
  console.table(summary);

  const problems: string[] = [];
  if (summary.failed) problems.push(`${summary.failed} export(s) did not succeed`);
  if (fiveXX) problems.push(`${fiveXX} 5xx response(s)`);
  if (summary['save p95 (ms)'] > SAVE_P95_BUDGET_MS) problems.push(`save p95 ${summary['save p95 (ms)']} ms > ${SAVE_P95_BUDGET_MS} ms`);
  if (problems.length) {
    console.error(`\nFAIL: ${problems.join('; ')}`);
    process.exitCode = 1;
  } else console.log('\nPASS');
}

process.on('SIGINT', () => void stopServer().then(() => process.exit(130)));
main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => stopServer());
