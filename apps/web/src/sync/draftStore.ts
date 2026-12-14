import { del, get, set } from 'idb-keyval';

/** Local-first draft: the real durability guarantee (fetch keepalive on unload is best effort). */
export interface Draft {
  markdown: string;
  /** Server rev the draft was edited on top of. */
  baseRev: number;
  updatedAt: number;
}

const key = (docId: string) => `draft:${docId}`;

export async function readDraft(docId: string): Promise<Draft | undefined> {
  try {
    const d = await get<Draft>(key(docId));
    return d && typeof d.markdown === 'string' ? d : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Serialised writer for one document's draft. Writes are coalesced to one per animation frame
 * and never overlap, so a late `put` can never resurrect a draft after `clear`.
 */
export class DraftWriter {
  private next: { op: 'put'; draft: Draft } | { op: 'clear' } | null = null;
  private frame = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly docId: string) {}

  put(draft: Draft) {
    this.next = { op: 'put', draft };
    this.schedule();
  }

  clear() {
    this.next = { op: 'clear' };
    this.schedule();
  }

  /** Write whatever is pending now (used on pagehide). */
  flushNow(): Promise<void> {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.drain();
    return this.chain;
  }

  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.drain();
    });
    // rAF does not run in hidden tabs: make sure the draft still lands.
    if (document.visibilityState === 'hidden') void this.flushNow();
  }

  private drain() {
    const job = this.next;
    this.next = null;
    if (!job) return;
    const k = key(this.docId);
    this.chain = this.chain
      .then(() => (job.op === 'put' ? set(k, job.draft) : del(k)))
      .catch(() => {
        /* private mode / quota: nothing we can do, the server save still runs */
      });
  }
}
