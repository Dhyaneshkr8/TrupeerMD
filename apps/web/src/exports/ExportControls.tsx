import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Popover from '@radix-ui/react-popover';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Check, ChevronDown, Download, FileArchive, FileDown, FileText, Loader2, RotateCw, X } from 'lucide-react';
import { normalizePageRange, type ExportJobDto, type PageSize } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { useUi } from '../state/store.ts';
import { isMac } from '../ui/Button.tsx';
import {
  dismissPending,
  isActive,
  loadPageSize,
  retryJob,
  retryPending,
  savePageSize,
  startExport,
  useExports,
  watch,
  type PendingItem,
} from './exportStore.ts';
import './exports.css';

const SIZE_LABEL: Record<PageSize, string> = { A4: 'A4', Letter: 'US Letter' };

export function ExportControls({ documentId }: { documentId: string }) {
  const [pageSize, setPageSize] = useState<PageSize>(loadPageSize);
  const trayOpen = useExports((s) => s.trayOpen);
  const setTrayOpen = useExports((s) => s.setTrayOpen);
  const allPending = useExports((s) => s.pending);
  const pending = useMemo(() => allPending.filter((p) => p.documentId === documentId), [allPending, documentId]);
  const anchorRef = useRef<HTMLDivElement>(null);

  // Same key + fn as the document screen, so this just reads the cache.
  const doc = useQuery({ queryKey: keys.document(documentId), queryFn: () => api.getDocument(documentId), staleTime: Infinity, gcTime: 0 });
  // `docRev` belongs to whichever document the editor holds; with none (or another) mounted it is stale.
  const storeRev = useUi((s) => (s.editor?.documentId === documentId ? s.docRev : 0));
  const currentRev = Math.max(storeRev, doc.data?.rev ?? 0);
  const title = doc.data?.title || 'Untitled';

  const jobsQ = useQuery({
    queryKey: keys.exports(documentId),
    queryFn: () => api.listExports(documentId),
    staleTime: 800,
    refetchInterval: (q) => ((q.state.data as ExportJobDto[] | undefined)?.some(isActive) ? 1000 : false),
  });
  const jobs = jobsQ.data ?? [];
  // Jobs started in an earlier page session are watched too, so their completion still toasts.
  useEffect(() => {
    for (const j of jobs) if (isActive(j)) watch(j);
  }, [jobs]);

  const activeCount = jobs.filter(isActive).length + pending.filter((p) => p.state !== 'failed').length;

  const [rangeOpen, setRangeOpen] = useState(false);
  // Page count of a whole-document export of THIS version and page size: the only number we can
  // know without rendering. A hint only; any other export's count may be stale.
  const knownPages = jobs.find((j) => j.status === 'succeeded' && !j.pages && j.pageCount && j.pageSize === pageSize && j.docRev === currentRev)?.pageCount ?? null;

  const run = useCallback(
    (size: PageSize, pages?: string | null) => startExport(documentId, title, size, pages),
    [documentId, title],
  );

  // Mod+P exports instead of printing (left alone while the annotator owns the keyboard).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const modKey = isMac ? e.metaKey : e.ctrlKey;
      if (!modKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return;
      if (useUi.getState().annotator) return;
      e.preventDefault();
      run(pageSize);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pageSize, run]);

  const choose = (size: PageSize) => {
    setPageSize(size);
    savePageSize(size);
    run(size);
  };

  return (
    <Popover.Root open={trayOpen} onOpenChange={setTrayOpen}>
      <Popover.Anchor asChild>
        <div className="xp" ref={anchorRef}>
          <div className="xp-split">
            <button
              className="btn btn-primary btn-md xp-main"
              onClick={() => run(pageSize)}
              title={`Export PDF (${SIZE_LABEL[pageSize]}) · ${isMac ? '⌘P' : 'Ctrl+P'}`}
              data-testid="export-pdf"
            >
              <FileDown size={15} />
              <span className="xp-label">Export PDF</span>
              <span className="xp-size">{pageSize === 'Letter' ? 'Letter' : 'A4'}</span>
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button className="btn btn-primary btn-md xp-chevron" aria-label="Export options" data-testid="export-menu">
                  <ChevronDown size={15} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="menu" sideOffset={6} align="end">
                  <DropdownMenu.Label className="menu-label">Export PDF as</DropdownMenu.Label>
                  {(['A4', 'Letter'] as const).map((s) => (
                    <DropdownMenu.Item key={s} className="menu-item" onSelect={() => choose(s)}>
                      <span className="xp-check">{pageSize === s && <Check size={14} />}</span>
                      {SIZE_LABEL[s]}
                      <span className="xp-dim">{s === 'A4' ? '210 × 297 mm' : '8.5 × 11 in'}</span>
                    </DropdownMenu.Item>
                  ))}
                  <DropdownMenu.Separator className="menu-sep" />
                  <DropdownMenu.Label className="menu-label">Download source</DropdownMenu.Label>
                  <DropdownMenu.Item className="menu-item" asChild>
                    <a href={api.exportUrl(documentId, 'md')} download data-testid="download-md">
                      <span className="xp-check"><FileText size={14} /></span>
                      Markdown (.md)
                    </a>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="menu-item" asChild>
                    <a href={api.exportUrl(documentId, 'zip')} download data-testid="download-zip">
                      <span className="xp-check"><FileArchive size={14} /></span>
                      With images (.zip)
                    </a>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="menu-sep" />
                  <DropdownMenu.Item className="menu-item" onSelect={() => setRangeOpen(true)} data-testid="export-range-item">
                    <span className="xp-check" />
                    Select pages…
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
          <PageRangeDialog
            open={rangeOpen}
            onOpenChange={setRangeOpen}
            knownPages={knownPages}
            pageSize={pageSize}
            onExport={(pages) => run(pageSize, pages)}
          />
          <Popover.Trigger asChild>
            <button className={`icon-btn xp-tray-btn${trayOpen ? ' is-active' : ''}`} aria-label={`Exports${activeCount ? ` (${activeCount} in progress)` : ''}`} data-testid="export-tray-toggle">
              <Download size={17} />
              {activeCount > 0 && <span className="xp-count">{activeCount}</span>}
            </button>
          </Popover.Trigger>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          className="xp-tray"
          align="end"
          sideOffset={8}
          onOpenAutoFocus={(e) => e.preventDefault()} // never steal focus from the editor
          onInteractOutside={(e) => {
            if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          data-testid="export-tray"
        >
          <div className="xp-tray-head">
            <span>Exports</span>
            <span className="xp-tray-sub">{title}</span>
            <button className="xp-x" aria-label="Close exports" onClick={() => setTrayOpen(false)}>
              <X size={14} />
            </button>
          </div>
          <div className="xp-items">
            {pending.map((p) => (
              <PendingRow key={p.key} item={p} />
            ))}
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} currentRev={currentRev} onExportAgain={() => run(j.pageSize, j.pages)} />
            ))}
            {!pending.length && !jobs.length && (
              <div className="xp-empty">{jobsQ.isPending ? 'Loading…' : 'No exports yet. Export PDF keeps rendering in the background while you edit.'}</div>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function useCountdown(until: number | undefined) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => force((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0;
}

function PendingRow({ item }: { item: PendingItem }) {
  const secs = useCountdown(item.state === 'busy' ? item.retryAt : undefined);
  return (
    <div className={`xp-item is-${item.state}`} data-testid="export-item" data-state={item.state}>
      <Meta title={item.title} pageSize={item.pageSize} pages={item.pages} />
      <div className="xp-status" role="status">
        {item.state === 'requesting' && (
          <>
            <Loader2 size={13} className="xp-spin" /> Starting…
          </>
        )}
        {item.state === 'busy' && (
          <>
            <Loader2 size={13} className="xp-spin" /> Busy — retrying in {secs}s
          </>
        )}
        {item.state === 'failed' && (
          <>
            <span className="xp-failed">
              <AlertTriangle size={13} /> Failed — {item.error}
            </span>
            <span className="xp-actions">
              <button className="xp-link" onClick={() => retryPending(item.key)}>
                <RotateCw size={12} /> Retry
              </button>
              <button className="xp-link muted" onClick={() => dismissPending(item.key)}>
                Dismiss
              </button>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function Meta({ title, pageSize, pages, rev, outdated }: { title: string; pageSize: PageSize; pages?: string | null; rev?: number; outdated?: boolean }) {
  return (
    <div className="xp-meta">
      <span className="xp-title" title={title}>
        {title}
      </span>
      <span className="xp-dot">·</span>
      <span>{SIZE_LABEL[pageSize]}</span>
      {pages && <span title="Selected pages">p. {pages}</span>}
      {rev !== undefined && (
        <>
          <span className="xp-dot">·</span>
          <span>v{rev}</span>
        </>
      )}
      {outdated && (
        <span className="xp-badge" title="The document changed after this export">
          Outdated
        </span>
      )}
    </div>
  );
}

function formatBytes(n: number | null) {
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function JobRow({ job, currentRev, onExportAgain }: { job: ExportJobDto; currentRev: number; onExportAgain(): void }) {
  const outdated = job.status !== 'failed' && job.docRev < currentRev;
  return (
    <div className={`xp-item is-${job.status}`} data-testid="export-item" data-state={job.status} data-job={job.id}>
      <Meta title={job.documentTitle || 'Untitled'} pageSize={job.pageSize} pages={job.pages} rev={job.docRev} outdated={outdated} />
      <div className="xp-status" role="status">
        {job.status === 'queued' && (
          <>
            <span className="xp-pulse" /> Queued · {job.queuePosition ? `${job.queuePosition} ahead` : 'next up'}
          </>
        )}
        {job.status === 'running' && (
          <>
            <Loader2 size={13} className="xp-spin" /> Rendering…
          </>
        )}
        {job.status === 'succeeded' && (
          <>
            <span className="xp-ready">
              <Check size={13} /> Ready{job.pageCount ? ` · ${job.pageCount} page${job.pageCount === 1 ? '' : 's'}` : ''}
              {job.bytes ? ` · ${formatBytes(job.bytes)}` : ''}
            </span>
            <span className="xp-actions">
              {job.downloadUrl && (
                <a className="xp-link strong" href={job.downloadUrl} download data-testid="export-download">
                  <Download size={12} /> Download
                </a>
              )}
              {outdated && (
                <button className="xp-link" onClick={onExportAgain}>
                  Export again
                </button>
              )}
            </span>
          </>
        )}
        {job.status === 'failed' && (
          <>
            <span className="xp-failed">
              <AlertTriangle size={13} /> Failed — {job.error || 'rendering failed'}
            </span>
            <span className="xp-actions">
              <button className="xp-link" onClick={() => void retryJob(job)}>
                <RotateCw size={12} /> Retry
              </button>
            </span>
          </>
        )}
      </div>
      {!isActive(job) && job.warnings.length > 0 && (
        <details className="xp-warn">
          <summary>
            {job.warnings.length} warning{job.warnings.length === 1 ? '' : 's'}
          </summary>
          <ul>
            {job.warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function PageRangeDialog({
  open,
  onOpenChange,
  knownPages,
  pageSize,
  onExport,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  knownPages: number | null;
  pageSize: PageSize;
  onExport: (pages: string | null) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (open) setText('');
  }, [open]);
  let parsed: string | null = null;
  let error: string | null = null;
  try {
    parsed = normalizePageRange(text);
  } catch (e) {
    error = (e as Error).message;
  }
  // Advisory only: the count can be stale, and the server rejects a range entirely past the end.
  const pastEnd = !!parsed && !!knownPages && Number(parsed.split(',')[0]!.split('-')[0]) > knownPages;
  const submit = () => {
    if (error || !parsed) return;
    onExport(parsed);
    onOpenChange(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" aria-describedby={undefined} data-testid="export-range-dialog">
          <div className="dialog-head">
            <Dialog.Title>Export selected pages</Dialog.Title>
            <Dialog.Close className="icon-btn" aria-label="Close">
              <X size={16} />
            </Dialog.Close>
          </div>
          <form
            className="xp-range"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label htmlFor="xp-range-input">Pages</label>
            <input
              id="xp-range-input"
              className="xp-range-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="e.g. 1-3, 5"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error && !!text}
              data-testid="export-range-input"
            />
            <p className="xp-range-hint" role={error && text ? 'alert' : undefined}>
              {error && text
                ? error
                : pastEnd
                  ? `This version had ${knownPages} page${knownPages === 1 ? '' : 's'} when last exported, so those pages may not exist.`
                  : knownPages
                    ? `This version: ${knownPages} page${knownPages === 1 ? '' : 's'} (${SIZE_LABEL[pageSize]}).`
                    : 'Page numbers match the full document; export once to see the total.'}
            </p>
            <div className="xp-range-actions">
              <button type="button" className="btn btn-ghost btn-md" onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary btn-md" disabled={!parsed || !!error} data-testid="export-range-go">
                Export PDF
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
