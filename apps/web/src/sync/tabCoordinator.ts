import { nanoid } from 'nanoid';

export interface SavedMessage {
  type: 'saved';
  from: string;
  rev: number;
  /** Omitted for very large documents (the receiver fetches). */
  markdown?: string;
}

export interface TabCoordinatorHandlers {
  /** This tab became (true) or stopped being (false) the autosave leader for the document. */
  onLeader(leader: boolean): void;
  /** Another tab saved (or restored) a newer revision. */
  onRemoteSaved(msg: SavedMessage): void;
}

const MAX_BROADCAST_MARKDOWN = 1024 * 1024;
/** Lock requests that fail for a reason other than being aborted/stolen (e.g. SecurityError) before we give up and lead alone. */
const MAX_LOCK_FAILURES = 3;
const LOCK_RETRY_BASE_MS = 250;

/** Channel input is untrusted (any same-origin script/tab): accept only a well-formed `saved` message. */
function parseSaved(data: unknown): SavedMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== 'saved' || typeof m.from !== 'string' || typeof m.rev !== 'number' || !Number.isInteger(m.rev))
    return null;
  if (m.markdown !== undefined && typeof m.markdown !== 'string') return null;
  return {
    type: 'saved',
    from: m.from,
    rev: m.rev,
    ...(m.markdown !== undefined ? { markdown: m.markdown as string } : {}),
  };
}
/** Grace before showing "open in another tab" (StrictMode remounts release + re-acquire quickly). */
const FOLLOWER_GRACE_MS = 350;

/**
 * Multi-tab safety for one document:
 * - BroadcastChannel `truppermd:doc:<id>` announces saved revisions to other tabs.
 * - Web Locks elect one tab that may autosave; the others are read-only until they take over
 *   ("Edit here" steals the lock) or the leader goes away. Without Web Locks every tab is a
 *   leader and the rev CAS (409) + broadcasts keep them honest.
 */
export class TabCoordinator {
  readonly tabId = nanoid(8);
  private channel: BroadcastChannel | null = null;
  private leader = false;
  private disposed = false;
  private release: (() => void) | null = null;
  private abort: AbortController | null = null;
  private graceT: ReturnType<typeof setTimeout> | null = null;
  /** Last role reported to the handler (null = nothing reported yet). */
  private reported: boolean | null = null;
  private lockFailures = 0;
  private graceRetry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly docId: string,
    private readonly h: TabCoordinatorHandlers,
  ) {}

  get isLeader() {
    return this.leader;
  }

  start() {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`truppermd:doc:${this.docId}`);
      this.channel.onmessage = (e: MessageEvent<unknown>) => {
        const msg = parseSaved(e.data);
        if (this.disposed || !msg || msg.from === this.tabId) return;
        this.h.onRemoteSaved(msg);
      };
    }
    if (!navigator.locks) {
      this.setLeader(true);
      return;
    }
    this.graceT = setTimeout(() => {
      this.graceT = null;
      if (!this.leader && !this.disposed) this.report(false);
    }, FOLLOWER_GRACE_MS);
    this.request(false);
  }

  /** "Edit here": take the autosave role from the other tab. */
  steal() {
    if (!navigator.locks || this.leader) return;
    this.abort?.abort();
    this.request(true);
  }

  announce(rev: number, markdown: string) {
    const msg: SavedMessage = { type: 'saved', from: this.tabId, rev };
    if (markdown.length <= MAX_BROADCAST_MARKDOWN) msg.markdown = markdown;
    try {
      this.channel?.postMessage(msg);
    } catch {
      /* closed channel */
    }
  }

  dispose() {
    this.disposed = true;
    if (this.graceT) clearTimeout(this.graceT);
    if (this.graceRetry) clearTimeout(this.graceRetry);
    this.abort?.abort();
    this.release?.();
    this.release = null;
    this.channel?.close();
    this.channel = null;
  }

  private request(steal: boolean) {
    const ac = new AbortController();
    this.abort = ac;
    const name = `truppermd:doc:${this.docId}`;
    const options: LockOptions = steal ? { steal: true } : { signal: ac.signal };
    navigator.locks
      .request(name, options, () => {
        if (this.disposed) return undefined;
        this.lockFailures = 0;
        this.setLeader(true);
        return new Promise<void>((resolve) => {
          this.release = resolve;
        });
      })
      .catch((e: unknown) => {
        // Aborted (disposed / about to steal) or our lock was stolen by another tab.
        if (this.disposed || ac !== this.abort) return;
        this.release = null;
        const stolen = (e as DOMException | undefined)?.name === 'AbortError';
        if (!stolen && ++this.lockFailures >= MAX_LOCK_FAILURES) {
          // Web Locks are unusable here (sandboxed frame, policy): behave like a browser without them.
          this.setLeader(true);
          return;
        }
        if (this.leader) this.setLeader(false);
        // Queue up again so we take over automatically when the other tab closes; back off on real errors.
        if (stolen) this.request(false);
        else this.graceRetry = setTimeout(() => this.request(false), LOCK_RETRY_BASE_MS * 2 ** this.lockFailures);
      });
  }

  private setLeader(leader: boolean) {
    if (this.graceT) {
      clearTimeout(this.graceT);
      this.graceT = null;
    }
    this.leader = leader;
    this.report(leader);
  }

  private report(leader: boolean) {
    if (this.reported === leader) return;
    this.reported = leader;
    this.h.onLeader(leader);
  }
}
