import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bookmark, ChevronRight, Folder, FolderOpen, FolderPlus, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { BookmarkGroupDto, DocumentSummary } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { IconButton } from '../ui/Button.tsx';
import { DocRow } from './DocRow.tsx';
import { refreshBookmarks } from './queries.ts';

const COLLAPSED_KEY = 'truppermd.bookmarks.collapsed';
const loadCollapsed = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const saveCollapsed = (ids: string[]) => {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(ids));
  } catch {
    /* private mode / quota: the collapsed state just isn't remembered */
  }
};

/** Bookmarks as a tree: groups (collapsible) holding documents, then ungrouped bookmarks. */
export function BookmarksPanel({ activeId, docs }: { activeId: string | null; docs: DocumentSummary[] | undefined }) {
  const marks = useQuery({ queryKey: keys.bookmarks, queryFn: api.listBookmarks });
  const [collapsed, setCollapsed] = useState<string[]>(loadCollapsed);
  const [editing, setEditing] = useState<string | null>(null);
  // Counts and the empty state need both lists; until then show a single loading line.
  const ready = !!marks.data && !!docs;
  const byId = new Map((docs ?? []).map((d) => [d.id, d]));

  const toggle = (id: string) => {
    const next = collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id];
    setCollapsed(next);
    saveCollapsed(next);
  };

  const newGroup = async () => {
    try {
      const g = await api.createBookmarkGroup('New group');
      await refreshBookmarks();
      setEditing(g.id);
    } catch (e) {
      toast.error(`Could not create the group: ${(e as Error).message}`);
    }
  };

  const groups = ready ? marks.data!.groups : [];
  const bookmarks = ready ? marks.data!.bookmarks.filter((b) => byId.has(b.documentId)) : [];
  const inGroup = (id: string | null) => bookmarks.filter((b) => b.groupId === id);
  const loose = inGroup(null);

  return (
    <div className="bm-panel" data-testid="bookmarks-panel">
      <div className="bm-toolbar">
        <span className="bm-heading">Bookmarks</span>
        <IconButton label="New group" onClick={() => void newGroup()} data-testid="new-group">
          <FolderPlus size={16} />
        </IconButton>
      </div>
      {!ready && !marks.isError && <div className="doc-list-empty">Loading…</div>}
      {marks.isError && <div className="doc-list-empty">Couldn’t load bookmarks.</div>}
      {ready && groups.length === 0 && bookmarks.length === 0 && (
        <div className="bm-empty">
          <Bookmark size={22} aria-hidden="true" />
          <p>No bookmarks yet.</p>
          <p className="bm-empty-hint">
            Use <strong>⋯ → Bookmark…</strong> on any document, and sort them into groups.
          </p>
        </div>
      )}
      <ul className="bm-list" aria-label="Bookmarks">
        {groups.map((g) => {
          const items = inGroup(g.id);
          const open = !collapsed.includes(g.id);
          return (
            <li key={g.id} className="bm-group">
              <GroupHeader
                group={g}
                count={items.length}
                open={open}
                editing={editing === g.id}
                onToggle={() => toggle(g.id)}
                onEdit={() => setEditing(g.id)}
                onDone={() => setEditing(null)}
              />
              {open && (
                <ul className="bm-children" id={`bm-children-${g.id}`}>
                  {items.length === 0 && (
                    <li className="bm-group-empty">Empty — bookmark a document into this group</li>
                  )}
                  {items.map((b) => (
                    <li key={b.documentId}>
                      <DocRow doc={byId.get(b.documentId)!} activeId={activeId} bookmarked nested />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {loose.map((b) => (
          <li key={b.documentId}>
            <DocRow doc={byId.get(b.documentId)!} activeId={activeId} bookmarked />
          </li>
        ))}
      </ul>
    </div>
  );
}

function GroupHeader({
  group,
  count,
  open,
  editing,
  onToggle,
  onEdit,
  onDone,
}: {
  group: BookmarkGroupDto;
  count: number;
  open: boolean;
  editing: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDone: () => void;
}) {
  const commit = async (raw: string) => {
    const name = raw.trim();
    onDone();
    if (!name || name === group.name) return;
    try {
      await api.renameBookmarkGroup(group.id, name);
      await refreshBookmarks();
    } catch (e) {
      toast.error(`Could not rename the group: ${(e as Error).message}`);
    }
  };

  const remove = async () => {
    try {
      await api.deleteBookmarkGroup(group.id);
      await refreshBookmarks();
      toast(`Deleted group “${group.name}”`, {
        description: count ? `${count} bookmark${count === 1 ? '' : 's'} kept at the top level` : undefined,
      });
    } catch (e) {
      toast.error(`Could not delete the group: ${(e as Error).message}`);
    }
  };

  return (
    <div className="doc-item bm-group-row">
      {editing ? (
        <div className="doc-rename">
          <Folder size={15} aria-hidden="true" />
          <GroupNameInput name={group.name} onCommit={(v) => void commit(v)} onCancel={onDone} />
        </div>
      ) : (
        <button
          className="bm-group-toggle"
          onClick={onToggle}
          onKeyDown={(e) => {
            // Double-click used to rename but toggled the group twice on the way; F2 matches documents.
            if (e.key === 'F2') {
              e.preventDefault();
              e.stopPropagation(); // the global F2 handler would otherwise start renaming the open document
              onEdit();
            }
          }}
          aria-expanded={open}
          aria-controls={open ? `bm-children-${group.id}` : undefined}
          title="Click to expand or collapse · F2 to rename"
        >
          <ChevronRight size={14} className={`bm-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
          {open ? <FolderOpen size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}
          <span className="doc-title">{group.name}</span>
          <span className="bm-count">{count}</span>
          <span className="sr-only"> bookmark{count === 1 ? '' : 's'}</span>
        </button>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="doc-more" aria-label={`More actions for group ${group.name}`}>
            <MoreHorizontal size={15} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="menu"
            sideOffset={4}
            align="start"
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <DropdownMenu.Item className="menu-item" onSelect={onEdit}>
              <Pencil size={14} /> Rename group
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item danger" onSelect={() => void remove()}>
              <Trash2 size={14} /> Delete group
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

/** Inline group rename. Enter commits, Escape cancels, blur commits; exactly one of them wins. */
function GroupNameInput({
  name,
  onCommit,
  onCancel,
}: {
  name: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const finished = useRef(false);
  const finish = (fn: () => void) => {
    if (finished.current) return;
    finished.current = true;
    fn();
  };
  return (
    <input
      className="rename-field"
      data-testid="group-rename-field"
      defaultValue={name}
      maxLength={80}
      aria-label="Group name"
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(() => onCommit(e.currentTarget.value));
        else if (e.key === 'Escape') finish(onCancel);
        e.stopPropagation();
      }}
      onBlur={(e) => finish(() => onCommit(e.currentTarget.value))}
    />
  );
}
