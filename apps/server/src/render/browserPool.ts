import { chromium, type Browser, type Page } from 'playwright';

const LAUNCH_ARGS = ['--font-render-hinting=none', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run'];

interface Generation {
  browser: Promise<Browser>;
  active: number;
  jobs: number;
  retiring: boolean;
}

export interface BrowserPoolOptions {
  /** Max concurrent pages (one browser context each). */
  size: number;
  /** Replace Chromium after this many jobs (bounds memory growth / leaks). */
  recycleAfter?: number;
  /** Replace Chromium if this process's RSS crosses this many MB. */
  maxRssMb?: number;
}

/**
 * One Chromium, N isolated contexts. Jobs beyond `size` wait for a slot. The browser is recycled
 * gracefully: a new generation takes new jobs while the old one drains and closes.
 */
export class BrowserPool {
  private gen: Generation | null = null;
  private waiters: (() => void)[] = [];
  private running = 0;
  private closed = false;

  constructor(private readonly opts: BrowserPoolOptions) {}

  private current(): Generation {
    const g = this.gen;
    if (g && !g.retiring) return g;
    const next: Generation = {
      browser: chromium.launch({ headless: true, args: LAUNCH_ARGS }),
      active: 0,
      jobs: 0,
      retiring: false,
    };
    next.browser.then((b) =>
      b.on('disconnected', () => {
        if (this.gen === next) this.gen = null;
      }),
    ).catch(() => {
      if (this.gen === next) this.gen = null;
    });
    this.gen = next;
    return next;
  }

  /** Resolves when a slot is free. A released slot is handed straight to the next waiter (never over-subscribed). */
  private async acquire() {
    if (this.running < this.opts.size) {
      this.running++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private release() {
    const next = this.waiters.shift();
    if (next) next(); // `running` stays as is: the slot changes hands
    else this.running--;
  }

  private maybeRetire(g: Generation) {
    const rssMb = process.memoryUsage().rss / 1024 / 1024;
    if (g.jobs >= (this.opts.recycleAfter ?? 50) || rssMb > (this.opts.maxRssMb ?? 1500)) g.retiring = true;
    if (g.retiring && g.active === 0) {
      if (this.gen === g) this.gen = null;
      g.browser.then((b) => b.close()).catch(() => undefined);
    }
  }

  /**
   * Run `fn` on a fresh page in its own context. `timeoutMs` bounds the whole job including
   * context/page creation (a wedged Chromium must not hold a slot forever); `signal` aborts early.
   */
  async withPage<T>(fn: (page: Page) => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (this.closed) throw new Error('Browser pool is closed');
    signal?.throwIfAborted();
    await this.acquire();
    const g = this.current();
    g.active++;
    g.jobs++;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const ctxPromise = g.browser.then((b) =>
      b.newContext({
        deviceScaleFactor: 1,
        colorScheme: 'light',
        locale: 'en-US',
        timezoneId: 'UTC',
        javaScriptEnabled: true,
        offline: false,
      }),
    );
    // Rejects on timeout or abort; raced against the real work below.
    const cutoff = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Render timed out after ${timeoutMs} ms`)), timeoutMs);
      if (signal) {
        onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Render aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    cutoff.catch(() => undefined); // never an unhandled rejection if the work finishes first
    try {
      return await Promise.race([ctxPromise.then(async (ctx) => fn(await ctx.newPage())), cutoff]);
    } catch (e) {
      // A crashed browser must not poison later jobs.
      const b = await g.browser.catch(() => null);
      if (!b || !b.isConnected()) g.retiring = true;
      throw e;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      // Closing the context also tears down a page that is still being created or used.
      await ctxPromise.then((c) => c.close()).catch(() => undefined);
      g.active--;
      this.maybeRetire(g);
      this.release();
    }
  }

  async close() {
    this.closed = true;
    const g = this.gen;
    this.gen = null;
    if (g) await g.browser.then((b) => b.close()).catch(() => undefined);
  }
}
