import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, ChevronRight, ImageIcon, Pencil, Tag, X } from 'lucide-react';
import { toast } from 'sonner';
import type { VersionSummaryDto } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { useUi } from '../state/store.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { copyVersion, nameCurrentVersion, renameVersion, restoreVersion } from './actions.ts';
import { absoluteTime, fullTime, groupSessions, plural, REASON_LABEL, relativeTime, summarize } from './model.ts';
import { VersionPreview } from './VersionPreview.tsx';
import './history.css';

export default function HistoryPanel(props: { documentId: string; onClose: () => void }) {
  const { documentId, onClose } = props;
  const [namedOnly, setNamedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [showChanges, setShowChanges] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<VersionSummaryDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState(false);
  const [now, setNow] = useState(Date.now());
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nameBtnRef = useRef<HTMLButtonElement>(null);

  // Focus management: move into the panel when it opens, give focus back to whatever opened it
  // (the toolbar button or the editor) when it closes. If that element is gone, do nothing.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);

  const list = useQuery({
    queryKey: [...keys.versions(documentId), namedOnly ? 'named' : 'all'],
    queryFn: () => api.listVersions(documentId, namedOnly),
    refetchInterval: 10_000,
    staleTime: 0,
  });
  const versions = list.data ?? [];

  // Relative times ("3 min ago") stay fresh.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => setNow(Date.now()), [list.dataUpdatedAt]);

  const groups = useMemo(() => groupSessions(versions, now), [versions, now]);
  const firstGroup = groups[0]?.key;
  // The newest session and the one holding the selected row always stay open, so the row you are
  // looking at can't vanish when a new session starts above it.
  const selectedGroup = selectedId ? groups.find((g) => g.versions.some((v) => v.id === selectedId))?.key : undefined;
  const isExpanded = (key: string) => key === firstGroup || key === selectedGroup || expanded.has(key);

  /** Rows the user can see/navigate (collapsed sessions show their newest entry only). */
  const visible = useMemo(
    () =>
      groups.flatMap((g) =>
        g.key === firstGroup || g.key === selectedGroup || expanded.has(g.key) ? g.versions : g.versions.slice(0, 1),
      ),
    [groups, expanded, firstGroup, selectedGroup],
  );
  // Roving tabindex: one row is a Tab stop (the selected one, else the first).
  const tabbableId = visible.some((v) => v.id === selectedId) ? selectedId : visible[0]?.id;
  const focusRow = (id: string | undefined) =>
    requestAnimationFrame(() => {
      const row = id ? listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"] .hp-row-main`) : null;
      (row ?? listRef.current)?.focus();
    });
  const selIndex = versions.findIndex((v) => v.id === selectedId);
  const selected = selIndex >= 0 ? versions[selIndex]! : null;
  const previousSummary = selIndex >= 0 ? versions[selIndex + 1] : undefined;

  // Selection vanished (thinned / filter switched).
  useEffect(() => {
    if (list.data && selectedId && selIndex < 0) {
      setSelectedId(null);
      setPreviewOpen(false);
    }
  }, [list.data, selectedId, selIndex]);

  const selDetail = useQuery({
    queryKey: keys.version(selectedId ?? 'none'),
    queryFn: () => api.getVersion(selectedId!),
    enabled: !!selectedId,
    staleTime: Infinity,
  });
  const prevDetail = useQuery({
    queryKey: keys.version(previousSummary?.id ?? 'none'),
    queryFn: () => api.getVersion(previousSummary!.id),
    enabled: !!previousSummary,
    staleTime: Infinity,
  });
  const summary = useMemo(
    () =>
      selDetail.data && prevDetail.data && selDetail.data.id === selectedId
        ? summarize(prevDetail.data, selDetail.data)
        : null,
    [selDetail.data, prevDetail.data, selectedId],
  );

  const select = (id: string, preview: boolean) => {
    setSelectedId(id);
    if (preview) setPreviewOpen(true);
    const g = groups.find((x) => x.versions.some((v) => v.id === id));
    if (g && !isExpanded(g.key)) setExpanded((s) => new Set(s).add(g.key));
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' }),
    );
  };
  /** Back from the preview or the confirm dialog: return to the row that was open. */
  const backToList = () => {
    setPreviewOpen(false);
    focusRow(selectedId ?? undefined);
  };

  // Esc: close preview first, then the panel (only when focus is in the panel).
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || confirmRef.current || useUi.getState().annotator) return;
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && panelRef.current?.contains(t)) return;
      if (previewOpen) {
        e.preventDefault();
        backToList();
      } else if (panelRef.current?.contains(document.activeElement)) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewOpen, onClose]); // eslint-disable-line react-hooks/exhaustive-deps

  // ↑/↓ (and Home/End) move between rows while a row has focus. Enter/Space are the rows' own button
  // behaviour, so session toggles and rename buttons keep working with the keyboard.
  const onListKey = (e: ReactKeyboardEvent) => {
    if (!(e.target as HTMLElement).classList.contains('hp-row-main') || !visible.length) return;
    const i = visible.findIndex(
      (v) => v.id === (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id,
    );
    const next =
      e.key === 'ArrowDown'
        ? i + 1
        : e.key === 'ArrowUp'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? visible.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    const row = visible[Math.min(visible.length - 1, Math.max(0, next))]!;
    select(row.id, previewOpen);
    focusRow(row.id);
  };

  const doRestore = async () => {
    const v = confirm;
    if (!v) return;
    setBusy(true);
    try {
      await restoreVersion(documentId, v);
      setConfirm(null);
      setPreviewOpen(false);
      setSelectedId(null);
    } catch (e) {
      toast.error(`Could not restore: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const doCopy = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await copyVersion(documentId, selected);
    } catch (e) {
      toast.error(`Could not make a copy: ${(e as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <aside
      className="side-panel hp"
      ref={panelRef}
      tabIndex={-1}
      aria-label="Version history"
      data-testid="history-panel"
      data-preview={previewOpen && !!selected}
    >
      <header className="hp-head">
        <h2>Version history</h2>
        <IconButton label="Close version history" shortcut="Esc" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="hp-tools">
        <label className="hp-switch">
          <input type="checkbox" role="switch" checked={namedOnly} onChange={(e) => setNamedOnly(e.target.checked)} />
          <span className="hp-switch-track" aria-hidden="true" />
          Only named versions
        </label>
        {!naming && (
          <Button
            ref={nameBtnRef}
            size="sm"
            variant="secondary"
            icon={<Tag size={14} />}
            onClick={() => setNaming(true)}
            data-testid="name-version"
          >
            Name current version
          </Button>
        )}
      </div>
      {naming && (
        <NameForm
          documentId={documentId}
          onDone={() => {
            setNaming(false);
            requestAnimationFrame(() => nameBtnRef.current?.focus());
          }}
        />
      )}

      <div className="hp-list" ref={listRef} tabIndex={-1} role="group" aria-label="Versions" onKeyDown={onListKey}>
        {list.isPending && <div className="hp-empty">Loading versions…</div>}
        {list.isError && (
          <div className="hp-empty">
            Couldn’t load history.{' '}
            <button className="hp-link" onClick={() => void list.refetch()}>
              Retry
            </button>
          </div>
        )}
        {list.data && versions.length === 0 && (
          <div className="hp-empty">
            {namedOnly
              ? 'No named versions yet. Use “Name current version” to mark a milestone.'
              : 'No versions yet. Versions are saved automatically as you edit.'}
          </div>
        )}
        {groups.map((g) => {
          const open = isExpanded(g.key);
          const collapsible = g.versions.length > 1 && g.key !== firstGroup;
          const rows = open ? g.versions : g.versions.slice(0, 1);
          return (
            <section key={g.key} className="hp-group">
              <div className="hp-group-head">
                {collapsible ? (
                  <button
                    className="hp-group-toggle"
                    aria-expanded={open}
                    onClick={() =>
                      setExpanded((s) => {
                        const n = new Set(s);
                        if (n.has(g.key)) n.delete(g.key);
                        else n.add(g.key);
                        return n;
                      })
                    }
                  >
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {g.label}
                    <span className="hp-group-count">{g.versions.length}</span>
                  </button>
                ) : (
                  <span className="hp-group-label">{g.label}</span>
                )}
              </div>
              <ul className="hp-rows">
                {rows.map((v) => (
                  <VersionRow
                    key={v.id}
                    v={v}
                    now={now}
                    documentId={documentId}
                    selected={v.id === selectedId}
                    tabbable={v.id === tabbableId}
                    // "Latest" is only meaningful against the full list, not the named-only filter.
                    isCurrent={!namedOnly && v.id === versions[0]?.id}
                    summary={v.id === selectedId ? summary : null}
                    onSelect={() => select(v.id, true)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {previewOpen && selected && (
        <VersionPreview
          summary={selected}
          version={selDetail.data?.id === selected.id ? selDetail.data : undefined}
          previous={previousSummary && prevDetail.data?.id === previousSummary.id ? prevDetail.data : undefined}
          hasPrevious={!!previousSummary}
          loading={selDetail.isFetching && !selDetail.data}
          error={selDetail.error}
          showChanges={showChanges}
          onToggleChanges={setShowChanges}
          onRestore={() => setConfirm(selected)}
          onCopy={() => void doCopy()}
          onBack={backToList}
          namedOnly={namedOnly}
          busy={busy}
        />
      )}

      <Dialog.Root open={!!confirm} onOpenChange={(o) => !o && !busy && setConfirm(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog hp-confirm" aria-describedby="hp-confirm-desc">
            <div className="dialog-head">
              <Dialog.Title>Restore this version?</Dialog.Title>
            </div>
            <p id="hp-confirm-desc">
              The document and its screenshots will go back to how they were{' '}
              {confirm ? `on ${absoluteTime(confirm.createdAt)}` : ''}. Your current state is saved as a version first,
              so you can undo this.
            </p>
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <Button variant="secondary" disabled={busy}>
                  Cancel
                </Button>
              </Dialog.Close>
              <Button variant="primary" onClick={() => void doRestore()} disabled={busy}>
                {busy ? 'Restoring…' : 'Restore'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  );
}

function VersionRow(props: {
  v: VersionSummaryDto;
  now: number;
  documentId: string;
  selected: boolean;
  tabbable: boolean;
  isCurrent: boolean;
  summary: ReturnType<typeof summarize> | null;
  onSelect(): void;
}) {
  const { v, summary } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(v.label ?? '');
  const saving = useRef(false);
  // Enter/blur commit, Escape cancels; whichever happens first wins (unmounting can still blur).
  const settled = useRef(false);

  const startEditing = () => {
    setDraft(v.label ?? '');
    settled.current = false;
    setEditing(true);
  };

  const commit = async () => {
    if (settled.current || saving.current) return;
    settled.current = true;
    const next = draft.trim();
    setEditing(false);
    if (next === (v.label ?? '')) return;
    saving.current = true;
    try {
      await renameVersion(props.documentId, v.id, next || null);
    } catch (e) {
      toast.error(`Could not rename: ${(e as Error).message}`);
    } finally {
      saving.current = false;
    }
  };

  const imageChangeList = summary ? Object.values(summary.images) : [];

  return (
    <li data-id={v.id} className={`hp-row${props.selected ? ' is-selected' : ''}`}>
      <button
        type="button"
        className="hp-row-main"
        data-testid="version-row"
        aria-current={props.selected ? 'true' : undefined}
        tabIndex={props.tabbable ? 0 : -1}
        onClick={props.onSelect}
      >
        <span className="hp-row-top">
          <span className="hp-time" title={fullTime(v.createdAt)}>
            {relativeTime(v.createdAt, props.now)}
          </span>
          <span className={`hp-chip r-${v.reason}`}>{REASON_LABEL[v.reason]}</span>
          {props.isCurrent && <span className="hp-current">Latest</span>}
        </span>
        {!editing && v.label && <span className="hp-label">{v.label}</span>}
        {v.description && v.reason !== 'restore' && <span className="hp-desc">{v.description}</span>}
        {v.reason === 'restore' && v.description && (
          <span className="hp-desc">
            {v.description.replace(/from (\S+)$/, (_m, iso: string) => `from ${absoluteTime(iso, props.now)}`)}
          </span>
        )}
        <span className="hp-meta">
          {v.imageCount > 0 && (
            <span>
              <ImageIcon size={12} aria-hidden="true" /> {plural(v.imageCount, 'image')}
            </span>
          )}
          <span>v{v.docRev}</span>
        </span>
      </button>
      {editing ? (
        <input
          className="input hp-rename-input"
          autoFocus
          value={draft}
          maxLength={120}
          placeholder="Version name"
          aria-label="Version name"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') void commit();
            if (e.key === 'Escape') {
              e.preventDefault();
              settled.current = true;
              setEditing(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="hp-rename"
          aria-label={v.label ? 'Rename version' : 'Name this version'}
          title={v.label ? 'Rename' : 'Name this version'}
          onClick={startEditing}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
      )}
      {props.selected && summary && (
        <div className="hp-badges" data-testid="change-badges">
          {summary.added > 0 && <span className="vp-chip add">+{plural(summary.added, 'block')}</span>}
          {summary.removed > 0 && <span className="vp-chip rem">−{plural(summary.removed, 'block')}</span>}
          {imageChangeList.map((c, i) => (
            <span key={i} className="vp-chip img">
              Image: {c.join(', ')}
            </span>
          ))}
          {summary.added + summary.removed + imageChangeList.length === 0 && (
            <span className="vp-chip">No content changes</span>
          )}
        </div>
      )}
    </li>
  );
}

function NameForm({ documentId, onDone }: { documentId: string; onDone(): void }) {
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!label.trim()) return;
    setSaving(true);
    try {
      await nameCurrentVersion(documentId, label.trim(), description.trim());
      toast.success(`Saved version “${label.trim()}”`);
      onDone();
    } catch (e) {
      toast.error(`Could not save the version: ${(e as Error).message}`);
      setSaving(false);
    }
  };
  return (
    <form
      className="hp-name"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <input
        className="input"
        autoFocus
        placeholder="Version name, e.g. “Sent for review”"
        maxLength={120}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        aria-label="Version name"
      />
      <input
        className="input"
        placeholder="Description (optional)"
        maxLength={500}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        aria-label="Description"
      />
      <div className="hp-name-actions">
        <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={saving || !label.trim()}>
          {saving ? 'Saving…' : 'Save version'}
        </Button>
      </div>
    </form>
  );
}
