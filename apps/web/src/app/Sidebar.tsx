import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bookmark, Download, FileArchive, FolderOpen, FolderUp, Plus, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { BookmarkDialog } from './BookmarkDialog.tsx';
import { BookmarksPanel } from './BookmarksPanel.tsx';
import { DocRow } from './DocRow.tsx';
import { SearchPanel } from './SearchPanel.tsx';
import { SidebarResizer } from './SidebarResizer.tsx';
import { navigate } from './router.ts';
import { refreshDocuments } from './queries.ts';
import { useCreateDocument } from './useCreateDocument.ts';
import { useUi, type SidebarTab } from '../state/store.ts';

const TABS = [
  { id: 'files', label: 'Files', Icon: FolderOpen },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'bookmarks', label: 'Bookmarks', Icon: Bookmark },
] as const;

/** Roving focus for the tab row: ←/→ move and activate, Home/End jump (WAI-ARIA tabs pattern). */
function tabKeyHandler(tab: SidebarTab, pick: (t: SidebarTab) => void) {
  return (e: React.KeyboardEvent<HTMLElement>) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next =
      e.key === 'ArrowRight'
        ? (i + 1) % TABS.length
        : e.key === 'ArrowLeft'
          ? (i + TABS.length - 1) % TABS.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? TABS.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const id = TABS[next]!.id;
    pick(id);
    document.getElementById(`sidebar-tab-${id}`)?.focus();
  };
}

export function Sidebar({ activeId }: { activeId: string | null }) {
  const docs = useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
  const marks = useQuery({ queryKey: keys.bookmarks, queryFn: api.listBookmarks });
  const bookmarkedIds = new Set(marks.data?.bookmarks.map((b) => b.documentId));
  const tab = useUi((s) => s.sidebarTab);
  const pickTab = useUi((s) => s.setSidebarTab);
  const onTabKey = tabKeyHandler(tab, pickTab);
  const zipInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);

  const create = useCreateDocument();

  const importFiles = async (files: File[]) => {
    if (!files.length) return;
    const t = toast.loading(`Importing ${files.length === 1 ? files[0]!.name : `${files.length} files`}…`);
    try {
      const res = await api.importFiles(files);
      await refreshDocuments();
      toast.success(`Imported ${res.documents.length} document${res.documents.length === 1 ? '' : 's'}`, {
        id: t,
        description: res.missing.length ? `${res.missing.length} image reference(s) could not be found` : undefined,
      });
      if (res.documents[0]) navigate(`/d/${res.documents[0].id}`);
    } catch (e) {
      toast.error(`Import failed: ${(e as Error).message}`, { id: t });
    }
  };

  return (
    <aside className="sidebar" id="sidebar" aria-label="Documents">
      <div className="brand">
        <img className="brand-logo brand-logo-light" src="/trupeer-icon-light.svg" alt="" width={26} height={26} />
        <img className="brand-logo brand-logo-dark" src="/trupeer-icon-dark.svg" alt="" width={26} height={26} />
        <span>trupperMD</span>
      </div>
      <div className="sidebar-actions">
        <Button
          variant="primary"
          size="sm"
          icon={<Plus size={15} />}
          onClick={() => create.mutate()}
          disabled={create.isPending}
        >
          New document
        </Button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton label="Import">
              <Upload size={16} />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu" sideOffset={4} align="end">
              <DropdownMenu.Item className="menu-item" onSelect={() => zipInput.current?.click()}>
                <Upload size={14} /> Markdown or .zip…
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => dirInput.current?.click()}>
                <FolderUp size={14} /> Folder…
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton label="Export all documents" data-testid="export-all-menu">
              <Download size={16} />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="menu" sideOffset={4} align="end">
              <DropdownMenu.Item className="menu-item" asChild>
                <a href={api.exportAllUrl()} download data-testid="export-all">
                  <FileArchive size={14} /> All documents (.zip)
                </a>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <input
          ref={zipInput}
          type="file"
          hidden
          multiple
          accept=".md,.markdown,.zip,image/*"
          onChange={(e) => {
            void importFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <input
          ref={dirInput}
          type="file"
          hidden
          {...({ webkitdirectory: '' } as object)}
          onChange={(e) => {
            void importFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
      <div
        className="sidebar-tabs"
        role="tablist"
        aria-label="Sidebar"
        aria-orientation="horizontal"
        onKeyDown={onTabKey}
      >
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            id={`sidebar-tab-${id}`}
            role="tab"
            aria-selected={tab === id}
            aria-controls="sidebar-panel"
            aria-label={label}
            title={label}
            tabIndex={tab === id ? 0 : -1}
            className={tab === id ? 'is-active' : ''}
            onClick={() => {
              pickTab(id);
              if (id === 'search') useUi.setState((s) => ({ searchFocus: s.searchFocus + 1 }));
            }}
            data-testid={`tab-${id}`}
          >
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="sidebar-panel" id="sidebar-panel" role="tabpanel" aria-labelledby={`sidebar-tab-${tab}`}>
        {tab === 'search' ? (
          <SearchPanel activeId={activeId} />
        ) : (
          <nav className="doc-list" aria-label={tab === 'files' ? 'Documents' : 'Bookmarks'}>
            {tab === 'files' ? (
              <>
                {docs.isLoading && <div className="doc-list-empty">Loading…</div>}
                {docs.data?.length === 0 && <div className="doc-list-empty">No documents yet</div>}
                {docs.data?.map((d) => (
                  <DocRow key={d.id} doc={d} activeId={activeId} bookmarked={bookmarkedIds.has(d.id)} />
                ))}
              </>
            ) : (
              <BookmarksPanel activeId={activeId} docs={docs.data} />
            )}
          </nav>
        )}
      </div>
      <BookmarkDialog />
      <div className="sidebar-foot">Saved to this computer · works offline</div>
      <SidebarResizer />
    </aside>
  );
}
