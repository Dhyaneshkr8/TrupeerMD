import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

type Log = { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };

/** Keeps one export worker child alive, restarting it with exponential backoff if it dies. */
export class WorkerSupervisor {
  private child: ChildProcess | null = null;
  private stopped = false;
  private restarts = 0;
  private up = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly log: Log) {}

  start() {
    if (this.stopped || this.child) return;
    let child: ChildProcess;
    try {
      child = fork(path.join(here, 'main.ts'), [], {
        execArgv: ['--import', 'tsx'],
        env: process.env,
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
    } catch (e) {
      this.log.warn({ err: String(e) }, 'could not start export worker');
      this.scheduleRestart();
      return;
    }
    this.child = child;
    // 'error' fires for spawn/IPC failures; without a listener it would crash the API process.
    child.on('error', (e) => this.log.warn({ err: String(e) }, 'export worker error'));
    child.on('message', (m) => {
      if (m === 'ready') {
        this.up = true;
        this.restarts = 0;
      }
    });
    child.on('exit', (code, signal) => {
      this.up = false;
      this.child = null;
      if (this.stopped) return;
      this.log.warn({ code, signal }, 'export worker exited; restarting');
      this.scheduleRestart();
    });
  }

  private scheduleRestart() {
    if (this.stopped) return;
    const delay = Math.min(30_000, 500 * 2 ** this.restarts++);
    this.timer = setTimeout(() => this.start(), delay);
    this.timer.unref();
  }

  get isUp() {
    return this.up;
  }

  poke() {
    if (this.child?.connected) this.child.send('poke');
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    const c = this.child;
    if (!c) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        c.kill('SIGKILL');
        resolve();
      }, 10_000);
      c.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      c.kill('SIGTERM');
    });
  }
}
