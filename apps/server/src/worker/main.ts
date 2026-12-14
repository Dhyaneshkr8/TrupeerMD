/**
 * Export worker process. Runs out-of-process by default so Chromium work (CPU, memory, crashes)
 * can never stall the API event loop or the editor's saves.
 */
import { loadConfig } from '../config.ts';
import { createContext } from '../context.ts';
import { startWorkerLoop } from './loop.ts';

const config = loadConfig();
const ctx = createContext(config);
const log = {
  info: (o: object, m?: string) => console.log(JSON.stringify({ level: 'info', src: 'worker', msg: m, ...o })),
  error: (o: object, m?: string) => console.error(JSON.stringify({ level: 'error', src: 'worker', msg: m, ...o })),
};
const loop = startWorkerLoop(ctx, log);
// Never die silently: log, and for a truly unexpected exception exit so the supervisor restarts a clean worker
// (unfinished jobs keep their lease and are reclaimed).
process.on('unhandledRejection', (err) => log.error({ err: String(err) }, 'unhandled rejection'));
process.on('uncaughtException', (err) => {
  log.error({ err: String(err) }, 'uncaught exception; exiting');
  process.exit(1);
});
process.on('message', (m) => {
  if (m === 'poke') loop.poke();
});
let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await loop.stop();
  ctx.db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('disconnect', shutdown); // parent died: do not linger as an orphan
log.info({ concurrency: config.exportConcurrency }, 'export worker started');
process.send?.('ready');
