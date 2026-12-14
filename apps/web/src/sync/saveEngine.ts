import type { DocumentDto } from '@truppermd/shared';
import { api, ApiError } from '../api/client.ts';
import type { SaveStatus } from '../state/store.ts';
import { DraftWriter } from './draftStore.ts';

const DEBOUNCE_MS = 800;
const MAX_WAIT_MS = 2000;
const KEEPALIVE_LIMIT = 60 * 1024;

export interface SaveEngineOptions {
  docId: string;
  markdown: string;
  rev: number;
  onStatus(s: SaveStatus): void;
  /** A save landed (rev advanced). */
  onSaved(dto: DocumentDto, markdown: string): void;
  /** Server answered 409: someone else saved first. */
  onConflict(): void;
}

type Block = 'conflict' | 'readonly' | null;

/**
 * Autosave for one document: debounce 800 ms / max wait 2 s, a single request in flight,
 * latest state wins, exponential backoff with jitter on network/5xx, draft cleared only after
 * the server confirmed exactly that content.
 */
export class SaveEngine {
  /** Markdown the server has (bytes as stored). */
  saved: string;
  rev: number;
  private pending: string | null = null;
  private inFlight: Promise<void> | null = null;
  private debounceT: ReturnType<typeof setTimeout> | null = null;
  private maxWaitT: ReturnType<typeof setTimeout> | null = null;
  private retryT: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private block: Block = null;
  private lastError: Error | null = null;
  private disposed = false;
  readonly draft: DraftWriter;

  constructor(private readonly o: SaveEngineOptions) {
    this.saved = o.markdown;
    this.rev = o.rev;
    this.draft = new DraftWriter(o.docId);
  }

  get dirty() {
    return (this.pending !== null && this.pending !== this.saved) || this.inFlight !== null;
  }
  get blocked(): Block {
    return this.block;
  }

  /** New editor state (already source-preserved). */
  update(markdown: string) {
    if (this.disposed) return;
    if (markdown === this.saved && !this.inFlight) {
      if (this.pending !== null) {
        this.pending = null;
        this.clearTimers();
        if (this.block !== 'readonly') this.draft.clear();
        if (!this.block) this.o.onStatus({ kind: 'saved', at: Date.now() });
      }
      return;
    }
    if (markdown === this.pending) return;
    this.pending = markdown;
    // A read-only (follower) tab never touches the draft: it belongs to the leader.
    if (this.block !== 'readonly') this.draft.put({ markdown, baseRev: this.rev, updatedAt: Date.now() });
    if (this.block) return;
    // While a retry is queued the backoff owns the timing; typing must not hammer a failing server.
    if (this.retryT) return;
    this.o.onStatus({ kind: 'dirty' });
    this.schedule();
  }

  /** Replace the baseline (initial load, reload after restore/remote save). Drops pending work. */
  reset(markdown: string, rev: number) {
    this.clearTimers();
    this.pending = null;
    this.saved = markdown;
    this.rev = rev;
    this.attempt = 0;
    if (this.block === 'conflict') this.block = null;
    if (this.block !== 'readonly') this.draft.clear();
    if (!this.block) this.o.onStatus({ kind: 'saved', at: Date.now() });
  }

  setReadonly(readonly: boolean) {
    if (readonly) {
      this.clearTimers();
      // An unresolved conflict outranks read-only: keep it so "Keep mine" still has its meaning.
      if (this.block === 'conflict') return;
      this.block = 'readonly';
      this.o.onStatus({ kind: 'readonly' });
    } else if (this.block === 'readonly') {
      this.block = null;
      if (this.pending !== null && this.pending !== this.saved) {
        this.o.onStatus({ kind: 'dirty' });
        this.schedule();
      } else {
        this.draft.clear(); // we are the leader now; nothing of ours is unsaved
        this.o.onStatus({ kind: 'saved', at: Date.now() });
      }
    }
  }

  /** Enter conflict mode (also used when another tab announces a newer rev while we are dirty). */
  markConflict() {
    this.clearTimers();
    this.block = 'conflict';
    this.o.onStatus({ kind: 'conflict' });
  }

  /** "Keep mine": overwrite the server state (server snapshots the other state as a version). */
  async forceSave(markdown: string): Promise<number> {
    if (this.block === 'readonly') throw new Error('This document is being edited in another tab');
    this.block = null;
    this.pending = markdown;
    await this.waitIdle();
    await this.run({ force: true });
    if (this.lastError) throw this.lastError;
    return this.rev;
  }

  /** Save everything now; resolves with the server rev, rejects if it cannot be saved. */
  async flush(): Promise<number> {
    this.clearTimers();
    for (let i = 0; i < 4; i++) {
      await this.waitIdle();
      if (this.pending === null || this.pending === this.saved) break;
      if (this.block === 'conflict')
        throw new Error('This document changed in another tab — resolve the conflict first');
      if (this.block === 'readonly') throw new Error('This document is being edited in another tab');
      await this.run({});
      if (this.lastError) throw this.lastError;
    }
    return this.rev;
  }

  /** Page is going away: best-effort keepalive save (the IndexedDB draft is the real guarantee). */
  flushOnHide(unloading: boolean) {
    void this.draft.flushNow();
    if (this.block || this.inFlight || this.pending === null || this.pending === this.saved) return;
    // Browsers cap keepalive bodies (~64 KiB). Over budget we skip on unload (the draft covers
    // it) but still save normally when the tab is merely hidden.
    const keepalive = new Blob([this.pending]).size <= KEEPALIVE_LIMIT;
    if (unloading && !keepalive) return;
    void this.run({ keepalive });
  }

  dispose() {
    this.disposed = true;
    this.clearTimers();
  }

  private async waitIdle() {
    while (this.inFlight) await this.inFlight;
  }

  private schedule() {
    if (this.block || this.disposed || this.retryT) return;
    if (this.debounceT) clearTimeout(this.debounceT);
    this.debounceT = setTimeout(() => void this.run({}), DEBOUNCE_MS);
    if (!this.maxWaitT) this.maxWaitT = setTimeout(() => void this.run({}), MAX_WAIT_MS);
  }

  private clearTimers() {
    for (const t of [this.debounceT, this.maxWaitT, this.retryT]) if (t) clearTimeout(t);
    this.debounceT = this.maxWaitT = this.retryT = null;
  }

  private run({ force = false, keepalive = false }: { force?: boolean; keepalive?: boolean }): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.disposed && !keepalive) return Promise.resolve();
    if ((this.block && !force) || this.block === 'readonly') return Promise.resolve();
    // `force` writes even when the text equals our baseline: the server may hold newer content.
    if (this.pending === null || (this.pending === this.saved && !force)) return Promise.resolve();
    this.clearTimers();
    const markdown = this.pending;
    const baseRev = this.rev;
    this.lastError = null;
    this.o.onStatus({ kind: 'saving' });
    const p = (async () => {
      try {
        const dto = await api.saveDocument(this.o.docId, markdown, baseRev, force, keepalive);
        this.attempt = 0;
        this.rev = dto.rev;
        this.saved = markdown;
        if (this.block === 'conflict') this.block = null;
        if (this.pending === markdown) {
          this.pending = null;
          this.draft.clear();
        } else if (this.pending !== null) {
          // More edits arrived while saving: the draft stays, rebased on the new rev.
          this.draft.put({ markdown: this.pending, baseRev: this.rev, updatedAt: Date.now() });
        }
        this.o.onSaved(dto, markdown);
        if (!this.disposed)
          this.o.onStatus(this.pending === null ? { kind: 'saved', at: Date.now() } : { kind: 'dirty' });
      } catch (e) {
        this.lastError = e instanceof Error ? e : new Error(String(e));
        if (this.disposed) return;
        if (e instanceof ApiError && e.isConflict) {
          this.markConflict();
          this.o.onConflict();
        } else if (!(e instanceof ApiError) || e.isRetryable) {
          const backoff = Math.min(30_000, 1000 * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
          // A 429/503 with Retry-After says exactly how long to stay away.
          const asked = e instanceof ApiError && e.retryAfter ? Math.min(120_000, e.retryAfter * 1000) : 0;
          const delay = Math.max(backoff, asked);
          this.attempt++;
          this.o.onStatus({ kind: 'offline', retryAt: Date.now() + delay });
          this.retryT = setTimeout(() => {
            this.retryT = null;
            void this.run({});
          }, delay);
        } else {
          this.o.onStatus({ kind: 'error', message: e.status === 413 ? 'document is too large' : e.message });
        }
      }
    })();
    this.inFlight = p.finally(() => {
      this.inFlight = null;
      if (
        !this.disposed &&
        !this.block &&
        !this.retryT &&
        this.pending !== null &&
        this.pending !== this.saved &&
        !this.lastError
      ) {
        this.schedule();
      }
    });
    return this.inFlight;
  }

  /** Called when the browser comes back online: retry immediately. */
  online() {
    if (this.retryT) {
      clearTimeout(this.retryT);
      this.retryT = null;
      void this.run({});
    }
  }
}
