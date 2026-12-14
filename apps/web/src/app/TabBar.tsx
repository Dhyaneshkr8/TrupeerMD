import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { FileText, Menu, Plus, X } from 'lucide-react';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { useTabs } from '../state/tabs.ts';
import { useUi } from '../state/store.ts';
import { dropIndex } from '../state/tabLogic.ts';
import { navigate } from './router.ts';
import { useCreateDocument } from './useCreateDocument.ts';

/** Custom drag type: a tab dropped on the editor must not insert its title as text. */
const TAB_MIME = 'application/x-truppermd-tab';

/** Obsidian-style tab strip: every open document is a tab; the URL carries the active one. */
export function TabBar({ activeId }: { activeId: string | null }) {
  const ids = useTabs((s) => s.ids);
  const closeTab = useTabs((s) => s.close);
  const closeOthers = useTabs((s) => s.closeOthers);
  const moveTab = useTabs((s) => s.move);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const setSidebarOpen = useUi((s) => s.setSidebarOpen);
  const [drag, setDrag] = useState<{ id: string; over: { id: string; after: boolean } | null } | null>(null);
  const docs = useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
  const strip = useRef<HTMLDivElement>(null);
  // The tab menu opens on right-click only: the Radix trigger would otherwise open it on every click.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const titleOf = (id: string) => docs.data?.find((d) => d.id === id)?.title || (docs.data ? 'Untitled' : '…');

  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, ids.length]);

  const create = useCreateDocument();

  // The tab strip lives inside the keyed DocumentScreen, so navigating remounts it: look the tab up
  // in the live DOM (not via the old ref) and retry for a few frames until the new strip exists.
  const focusTab = (id: string | undefined, attempts = 12) =>
    requestAnimationFrame(() => {
      const el = id ? document.querySelector<HTMLElement>(`.tabbar [data-doc-id="${id}"]`) : null;
      if (el) el.focus();
      else if (id && attempts > 0) focusTab(id, attempts - 1);
      else document.querySelector<HTMLElement>('[data-testid="tab-new"]')?.focus();
    });

  /** `focus`: keyboard closes hand focus to the tab that takes over (or the "+" button). */
  const close = (id: string, focus = false) => {
    const wasActive = id === activeId;
    const next = closeTab(id);
    if (wasActive) navigate(next ? `/d/${next}` : '/');
    if (focus) focusTab(wasActive ? (next ?? undefined) : (activeId ?? undefined));
  };

  return (
    <div className="tabbar" data-testid="tabbar">
      <button
        className="menu-toggle"
        aria-label="Open document list"
        aria-controls="sidebar"
        aria-expanded={sidebarOpen}
        data-testid="sidebar-toggle"
        onClick={() => setSidebarOpen(!sidebarOpen)}
      >
        <Menu size={18} />
      </button>
      <div className="tabbar-strip" role="tablist" aria-label="Open documents" ref={strip}>
        {ids.map((id, index) => {
          const active = id === activeId;
          const title = titleOf(id);
          return (
            <DropdownMenu.Root
              key={id}
              open={menuFor === id}
              onOpenChange={(o) => !o && setMenuFor(null)}
              modal={false}
            >
              <div
                className={`tab${active ? ' is-active' : ''}${drag?.id === id ? ' is-dragging' : ''}${drag?.over?.id === id && drag.id !== id ? (drag.over.after ? ' drop-after' : ' drop-before') : ''}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData(TAB_MIME, id);
                  setDrag({ id, over: null });
                }}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  const r = e.currentTarget.getBoundingClientRect();
                  const after = e.clientX > r.left + r.width / 2;
                  if (drag.over?.id !== id || drag.over.after !== after) setDrag({ id: drag.id, over: { id, after } });
                }}
                onDrop={(e) => {
                  if (!drag?.over) return;
                  e.preventDefault();
                  moveTab(drag.id, dropIndex(ids, drag.id, drag.over.id, drag.over.after));
                  setDrag(null);
                }}
                onDragEnd={() => setDrag(null)}
                role="tab"
                aria-selected={active}
                aria-controls={active ? 'doc-canvas' : undefined}
                data-testid="tab"
                data-doc-id={id}
                tabIndex={active || (activeId === null && index === 0) ? 0 : -1}
                title={title}
                onClick={() => navigate(`/d/${id}`)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    close(id);
                  }
                }}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/d/${id}`);
                    return;
                  }
                  if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault();
                    close(id, true);
                    return;
                  }
                  const i = ids.indexOf(id);
                  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                  if (dir && e.altKey && e.shiftKey) {
                    // Keyboard reorder: ⌥⇧← / ⌥⇧→
                    e.preventDefault();
                    moveTab(id, i + dir);
                    focusTab(id); // the keyed node moves in the DOM and can lose focus
                    return;
                  }
                  const target = dir
                    ? ids[i + dir]
                    : e.key === 'Home'
                      ? ids[0]
                      : e.key === 'End'
                        ? ids[ids.length - 1]
                        : undefined;
                  if (target && target !== id) {
                    e.preventDefault();
                    navigate(`/d/${target}`);
                    focusTab(target);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuFor(id);
                }}
              >
                {/* Zero-size anchor for the context menu: the tab itself must not be the Radix trigger,
                      whose pointerdown handler would cancel native drag-and-drop. */}
                <DropdownMenu.Trigger asChild>
                  <span className="tab-menu-anchor" aria-hidden="true" />
                </DropdownMenu.Trigger>
                <FileText size={13} aria-hidden="true" className="tab-icon" />
                <span className="tab-title">{title}</span>
                <span
                  className="tab-close"
                  // A button inside role=tab is not exposed (tab children are presentational), so it is
                  // hidden from AT; keyboard users close with Delete (or ⌥W), pointer users click it.
                  aria-hidden="true"
                  data-testid="tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    close(id);
                  }}
                >
                  <X size={13} />
                </span>
              </div>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="menu"
                  sideOffset={2}
                  align="start"
                  onCloseAutoFocus={(e) => {
                    // The trigger is a hidden anchor; hand focus back to the tab itself (if it still exists).
                    e.preventDefault();
                    focusTab(id);
                  }}
                >
                  <DropdownMenu.Item className="menu-item" onSelect={() => close(id)}>
                    Close
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="menu-item"
                    disabled={ids.length < 2}
                    onSelect={() => {
                      closeOthers(id);
                      if (id !== activeId) navigate(`/d/${id}`);
                    }}
                  >
                    Close others
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          );
        })}
      </div>
      <button
        className="tab-new"
        aria-label="New tab"
        title="New document in a new tab"
        data-testid="tab-new"
        onClick={() => create.mutate()}
        disabled={create.isPending}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}
