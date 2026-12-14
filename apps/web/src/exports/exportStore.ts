import { create } from 'zustand';
import { toast } from 'sonner';
import type { ExportJobDto, PageSize } from '@truppermd/shared';
import { ApiError, api } from '../api/client.ts';
import { keys, queryClient } from '../api/queryClient.ts';
import { useUi } from '../state/store.ts';

/**
 * Client side of async PDF export. The server owns the queue; this module only
 *  - turns clicks into requests (flush → request → 409 retry once → 429 auto-retry),
 *  - keeps local "pending" items for requests that have no job yet (requesting / busy / failed),
 *  - watches every job it started (across documents) and toasts when it finishes.
 * Nothing here ever blocks the editor.
 */

export type PendingState = 'requesting' | 'busy' | 'failed';

export interface PendingItem {
  key: string;
  documentId: string;
  title: string;
  pageSize: PageSize;
  pages?: string | null;
  state: PendingState;
  /** epoch ms when a 429 retry fires */
  retryAt?: number;
  error?: string;
  createdAt: number;
}

interface ExportState {
  pending: PendingItem[];
  trayOpen: boolean;
  setTrayOpen(open: boolean): void;
  /** job id -> last known status, for jobs we are watching */
  watched: Record<string, { documentId: string; status: ExportJobDto['status'] }>;
}

export const useExports = create<ExportState>((set) => ({
  pending: [],
  trayOpen: false,
  setTrayOpen: (trayOpen) => set({ trayOpen }),
  watched: {},
}));

const PAGE_SIZE_KEY = 'truppermd:export-page-size';

export function loadPageSize(): PageSize {
  try {
    return localStorage.getItem(PAGE_SIZE_KEY) === 'Letter' ? 'Letter' : 'A4';
  } catch {
    return 'A4';
  }
}
export function savePageSize(p: PageSize) {
  try {
    localStorage.setItem(PAGE_SIZE_KEY, p);
  } catch {
    /* private mode */
  }
}

export const isActive = (j: ExportJobDto) => j.status === 'queued' || j.status === 'running';

let seq = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function patch(key: string, p: Partial<PendingItem>) {
  useExports.setState((s) => ({ pending: s.pending.map((x) => (x.key === key ? { ...x, ...p } : x)) }));
}
function drop(key: string) {
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.delete(key);
  useExports.setState((s) => ({ pending: s.pending.filter((x) => x.key !== key) }));
}

/** Merge a job into the cached list for its document (newest first, max 10). */
function upsertJob(job: ExportJobDto) {
  queryClient.setQueryData<ExportJobDto[]>(keys.exports(job.documentId), (old) => {
    const rest = (old ?? []).filter((j) => j.id !== job.id);
    return [job, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10);
  });
}

export function watch(job: ExportJobDto) {
  if (!isActive(job)) return;
  useExports.setState((s) =>
    s.watched[job.id] ? s : { watched: { ...s.watched, [job.id]: { documentId: job.documentId, status: job.status } } },
  );
  ensureWatcher();
}

/** Start an export of the current document state. Safe to call many times in a row. */
export function startExport(documentId: string, title: string, pageSize: PageSize, pages?: string | null) {
  const key = `p${++seq}`;
  useExports.setState((s) => ({
    pending: [{ key, documentId, title, pageSize, pages, state: 'requesting', createdAt: Date.now() }, ...s.pending],
    trayOpen: true,
  }));
  void attempt(key, false);
}

export function retryPending(key: string) {
  patch(key, { state: 'requesting', error: undefined, retryAt: undefined });
  void attempt(key, false);
}
export const dismissPending = drop;

async function currentRev(documentId: string): Promise<number | undefined> {
  const ui = useUi.getState();
  const bridge = ui.editor;
  if (bridge && bridge.documentId === documentId) {
    const rev = await bridge.flush();
    ui.setDocRev(rev);
    return rev;
  }
  const cached = queryClient.getQueryData<{ rev: number }>(keys.document(documentId));
  return cached?.rev;
}

async function attempt(key: string, staleRetried: boolean): Promise<void> {
  const item = useExports.getState().pending.find((x) => x.key === key);
  if (!item) return;
  let rev: number | undefined;
  try {
    // If we already hit a stale-rev conflict and there's no editor to flush, let the server use its head.
    rev = staleRetried && !useUi.getState().editor ? undefined : await currentRev(item.documentId);
  } catch (e) {
    patch(key, { state: 'failed', error: `Couldn’t save your latest changes (${(e as Error).message})` });
    return;
  }
  try {
    const job = await api.requestExport(item.documentId, item.pageSize, rev, item.pages);
    drop(key);
    upsertJob(job);
    watch(job);
    if (job.status === 'succeeded') notifyDone(job); // deduped against an identical finished export
  } catch (e) {
    if (!(e instanceof ApiError)) {
      patch(key, { state: 'failed', error: (e as Error).message });
      return;
    }
    if (e.status === 409 && !staleRetried) return attempt(key, true);
    if (e.status === 429) {
      const secs = Math.max(1, e.retryAfter ?? 10);
      patch(key, { state: 'busy', retryAt: Date.now() + secs * 1000 });
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          patch(key, { state: 'requesting', retryAt: undefined });
          void attempt(key, false);
        }, secs * 1000),
      );
      return;
    }
    patch(key, { state: 'failed', error: e.status === 0 ? 'You appear to be offline' : e.message });
  }
}

export async function retryJob(job: ExportJobDto) {
  try {
    const next = await api.retryExport(job.id);
    upsertJob(next);
    watch(next);
    useExports.getState().setTrayOpen(true);
  } catch (e) {
    toast.error(`Couldn’t retry the export: ${(e as Error).message}`);
  }
}

export function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function notifyDone(job: ExportJobDto) {
  if (!job.downloadUrl) return;
  const url = job.downloadUrl;
  toast.success('PDF ready', {
    id: `export-${job.id}`,
    description: `${job.documentTitle || 'Untitled'} · ${job.pageSize === 'Letter' ? 'US Letter' : 'A4'}${job.pageCount ? ` · ${job.pageCount} page${job.pageCount === 1 ? '' : 's'}` : ''}`,
    action: { label: 'Download', onClick: () => download(url) },
  });
}

/* ---------- watcher: polls every document that has a watched active job, once per second ---------- */

let watcher: ReturnType<typeof setInterval> | null = null;
let ticking = false;
/** Consecutive failed lookups per watched job / document; a permanent error stops being polled. */
const failures = new Map<string, number>();
const MAX_FAILURES = 8;

const bumpFailure = (key: string) => {
  const n = (failures.get(key) ?? 0) + 1;
  failures.set(key, n);
  return n >= MAX_FAILURES;
};

function unwatch(ids: string[]) {
  if (!ids.length) return;
  useExports.setState((s) => {
    const next = { ...s.watched };
    for (const id of ids) {
      delete next[id];
      failures.delete(id);
    }
    return { watched: next };
  });
}

function ensureWatcher() {
  if (watcher) return;
  watcher = setInterval(() => void tick(), 1000);
  // Polling pauses while the tab is hidden; catch up the moment it is visible again.
  document.addEventListener('visibilitychange', onVisible);
}
const onVisible = () => {
  if (!document.hidden && watcher) void tick();
};

function stopWatcher() {
  if (watcher) clearInterval(watcher);
  watcher = null;
  document.removeEventListener('visibilitychange', onVisible);
}

async function tick() {
  if (ticking || document.hidden) return;
  ticking = true;
  try {
    const watched = useExports.getState().watched;
    const docs = new Set(Object.values(watched).map((w) => w.documentId));
    if (!docs.size) {
      stopWatcher();
      return;
    }
    await Promise.all(
      [...docs].map(async (documentId) => {
        let jobs: ExportJobDto[];
        try {
          // staleTime lets the tray's own refetchInterval and this watcher share one request.
          jobs = await queryClient.fetchQuery({ queryKey: keys.exports(documentId), queryFn: () => api.listExports(documentId), staleTime: 800 });
        } catch {
          // Transient (offline, 5xx) — try again next tick, but not forever.
          if (bumpFailure(`doc:${documentId}`)) {
            failures.delete(`doc:${documentId}`);
            unwatch(Object.entries(watched).filter(([, w]) => w.documentId === documentId).map(([id]) => id));
          }
          return;
        }
        failures.delete(`doc:${documentId}`);
        for (const [id, w] of Object.entries(watched)) {
          if (w.documentId !== documentId) continue;
          let job = jobs.find((j) => j.id === id);
          if (!job) {
            try {
              job = await api.getExport(id);
              upsertJob(job);
              failures.delete(id);
            } catch (e) {
              // 404 / 410: the job is gone for good. Anything else gets a few more tries.
              if ((e instanceof ApiError && (e.status === 404 || e.status === 410)) || bumpFailure(id)) unwatch([id]);
              continue;
            }
          }
          if (job.status === w.status) continue;
          if (job.status === 'succeeded') notifyDone(job);
          else if (job.status === 'failed') {
            const j = job;
            toast.error('Export failed', {
              id: `export-${j.id}`,
              description: j.error ?? undefined,
              action: { label: 'Retry', onClick: () => void retryJob(j) },
            });
          }
          useExports.setState((s) => {
            const next = { ...s.watched };
            if (isActive(job)) next[id] = { documentId, status: job.status };
            else delete next[id];
            return { watched: next };
          });
        }
      }),
    );
  } finally {
    ticking = false;
  }
}
