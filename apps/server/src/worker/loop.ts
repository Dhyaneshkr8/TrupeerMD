import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppContext } from '../context.ts';
import { PermanentError } from '../domain/errors.ts';
import { LEASE_MS, type ClaimedJob } from '../domain/exports.ts';
import { BrowserPool } from '../render/browserPool.ts';
import { renderPdf } from '../render/pdf.ts';
import { writeFileAtomic } from '../storage/blobStore.ts';

export interface WorkerLoop {
  /** Wake the loop immediately (new job enqueued). */
  poke(): void;
  stop(): Promise<void>;
  readonly active: number;
}

type Log = { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };

/**
 * Pulls jobs from the durable queue with bounded concurrency. Each job holds a lease and
 * heartbeats while rendering; a crash mid-render simply lets the lease expire and the job is
 * picked up again. Output is written atomically to exports/<snapshotHash>.pdf.
 */
export function startWorkerLoop(ctx: AppContext, log: Log, opts: { concurrency?: number; pollMs?: number } = {}): WorkerLoop {
  const concurrency = opts.concurrency ?? ctx.config.exportConcurrency;
  const pool = new BrowserPool({ size: concurrency, recycleAfter: 50, maxRssMb: 1500 });
  const workerId = `w-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  let active = 0;
  let claims = 0;
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  const inflight = new Set<Promise<void>>();

  /** `owner` is unique per claim, so a reclaimed job can never be confused with its stale earlier run. */
  const run = async (job: ClaimedJob, owner: string) => {
    const started = Date.now();
    const lease = new AbortController();
    const lose = (why: string) => {
      if (!lease.signal.aborted) lease.abort(new Error(why));
    };
    // A heartbeat that throws (SQLITE_BUSY ...) must not kill the process; it only counts as lost
    // after the lease can no longer be extended, i.e. when the DB says another claimant owns it.
    const hb = setInterval(() => {
      try {
        if (!ctx.queue.heartbeat(job.id, owner)) lose('Export lease was lost');
      } catch (e) {
        log.error({ job: job.id, err: String(e) }, 'heartbeat failed');
      }
    }, Math.floor(LEASE_MS / 3));
    try {
      const out = path.join(ctx.paths.exports, `${job.hash}.pdf`);
      const result = await renderPdf(job.snapshot, { pool, rasters: ctx.rasters }, lease.signal);
      lease.signal.throwIfAborted();
      await writeFileAtomic(out, result.pdf);
      const recorded = ctx.queue.succeed(job.id, owner, {
        filePath: out,
        bytes: result.pdf.byteLength,
        pageCount: result.pageCount,
        warnings: result.warnings,
      });
      if (recorded) log.info({ job: job.id, ms: Date.now() - started, pages: result.pageCount }, 'export succeeded');
      else log.error({ job: job.id }, 'export finished after its lease was lost; result discarded');
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (lease.signal.aborted) {
        log.error({ job: job.id, err: message }, 'export abandoned (lease lost)');
        return; // someone else owns the job now
      }
      log.error({ job: job.id, attempt: job.attempts, err: message }, 'export failed');
      try {
        ctx.queue.fail(job.id, owner, 'Rendering failed: ' + message.split('\n')[0], job.attempts, Date.now(), e instanceof PermanentError);
      } catch (err) {
        // The lease will expire and the job is reclaimed; just never take the worker down.
        log.error({ job: job.id, err: String(err) }, 'could not record export failure');
      }
    } finally {
      clearInterval(hb);
    }
  };

  const tick = () => {
    clearTimeout(timer);
    if (stopping) return;
    try {
      while (active < concurrency) {
        const owner = `${workerId}:${++claims}`;
        const job = ctx.queue.claim(owner);
        if (!job) break;
        active++;
        const p: Promise<void> = run(job, owner)
          .catch((e) => log.error({ job: job.id, err: String(e) }, 'export run crashed'))
          .finally(() => {
            active--;
            inflight.delete(p);
            tick();
          });
        inflight.add(p);
      }
    } catch (e) {
      log.error({ err: String(e) }, 'queue claim failed');
    }
    timer = setTimeout(tick, opts.pollMs ?? 500);
  };

  void fsp.mkdir(ctx.paths.exports, { recursive: true }).then(tick);

  return {
    poke: () => setImmediate(tick),
    get active() {
      return active;
    },
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await Promise.allSettled([...inflight]);
      await pool.close();
    },
  };
}
