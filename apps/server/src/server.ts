import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createContext, type AppContext } from './context.ts';
import { readDirectory } from './domain/importer.ts';
import { startWorkerLoop, type WorkerLoop } from './worker/loop.ts';
import { WorkerSupervisor } from './worker/supervisor.ts';

/** First run: import the three supplied samples so reviewers land on real content. */
export async function seedSamples(ctx: AppContext, log: { info: (o: object, m?: string) => void }) {
  if (!ctx.config.seedSamples || ctx.docs.count() > 0 || !fs.existsSync(ctx.config.samplesDir)) return;
  const dirs = (await fsp.readdir(ctx.config.samplesDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse(); // newest-updated first in the sidebar => import 01 last so it appears on top
  for (const d of dirs) {
    const bundle = await readDirectory(path.join(ctx.config.samplesDir, d));
    const res = await ctx.importer.importBundle(bundle);
    log.info({ sample: d, missing: res.missing.length }, 'seeded sample');
  }
}

async function main() {
  const config = loadConfig();
  const ctx = createContext(config);
  let loop: WorkerLoop | null = null;
  let supervisor: WorkerSupervisor | null = null;
  const app = await buildApp(ctx, {
    logger: { level: config.logLevel },
    onEnqueue: () => (loop ? loop.poke() : supervisor?.poke()),
    workerState: () => (loop ? 'embedded' : supervisor?.isUp ? 'up' : 'down'),
  });
  await seedSamples(ctx, app.log);

  if (config.embeddedWorker) loop = startWorkerLoop(ctx, app.log);
  else {
    supervisor = new WorkerSupervisor(app.log);
    supervisor.start();
  }

  // Periodic housekeeping: idle-snapshot cadence and export retention.
  const sweep = setInterval(() => {
    try {
      ctx.versions.sweep();
      const cutoff = new Date(Date.now() - config.exportRetentionMs).toISOString();
      for (const f of ctx.queue.expire(cutoff)) fs.rm(f, { force: true }, () => undefined);
    } catch (err) {
      app.log.error({ err }, 'sweep failed');
    }
  }, 30_000);
  sweep.unref();

  // Raster cache bound: at startup and then every 10 minutes.
  const pruneRasters = () =>
    ctx.rasters.prune(config.rasterCacheBytes).then(
      (n) => n && app.log.info({ evicted: n }, 'raster cache pruned'),
      (err) => app.log.error({ err }, 'raster prune failed'),
    );
  void pruneRasters();
  const prune = setInterval(() => void pruneRasters(), 10 * 60_000);
  prune.unref();

  let closing = false;
  const shutdown = async () => {
    if (closing) return; // a second signal while closing must not run the teardown twice
    closing = true;
    clearInterval(sweep);
    clearInterval(prune);
    await app.close();
    await loop?.stop();
    await supervisor?.stop();
    ctx.versions.sweep(Date.now() + 10 * 60_000); // capture pending edits as a version
    ctx.db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`trupperMD ready on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
