import { lazy, Suspense, useEffect, type CSSProperties } from 'react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Tooltip from '@radix-ui/react-tooltip';
import { BookOpen, Check, History, Keyboard, Moon, Pencil, Sun } from 'lucide-react';
import { Toaster } from 'sonner';
import { api, ApiError } from '../api/client.ts';
import { keys, queryClient } from '../api/queryClient.ts';
import { Editor } from '../editor/Editor.tsx';
import { ExportControls } from '../exports/ExportControls.tsx';
import { useUi } from '../state/store.ts';
import { useTabs } from '../state/tabs.ts';
import { neighbourTab, tabByNumber } from '../state/tabLogic.ts';
import { useTheme } from '../state/theme.ts';
import { parseTheme } from '../state/themeLogic.ts';
import { Button, IconButton, isMac } from '../ui/Button.tsx';
import { navigate, useDocumentId } from './router.ts';
import { RenameField } from './RenameField.tsx';
import { SHORTCUTS } from './shortcuts.ts';
import { ShortcutsDialog } from './ShortcutsDialog.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TabBar } from './TabBar.tsx';
import { StatusChip } from './StatusChip.tsx';
import { isNarrow, useDrawer } from './useDrawer.ts';

const Annotator = lazy(() => import('../annotator/Annotator.tsx'));
const HistoryPanel = lazy(() => import('../history/HistoryPanel.tsx'));

const THEMES = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
] as const;

/** Light (default) or Dark (VS Code Dark+): only the user switches it. */
function ThemeMenu() {
  const theme = useTheme((s) => s.theme);
  const setTheme = useTheme((s) => s.setTheme);
  const Current = THEMES.find((t) => t.value === theme)!.Icon;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton label={`Theme: ${theme}`} data-testid="theme-toggle">
          <Current size={17} />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" sideOffset={6} align="end">
          <DropdownMenu.RadioGroup value={theme} onValueChange={(v) => setTheme(parseTheme(v))}>
            {THEMES.map(({ value, label, Icon }) => (
              <DropdownMenu.RadioItem key={value} value={value} className="menu-item" data-testid={`theme-${value}`}>
                <Icon size={14} /> {label}
                <DropdownMenu.ItemIndicator className="menu-check">
                  <Check size={14} />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function DocumentScreen({ id }: { id: string }) {
  const doc = useQuery({
    queryKey: keys.document(id),
    queryFn: () => api.getDocument(id),
    staleTime: Infinity,
    gcTime: 0,
  });
  const historyOpen = useUi((s) => s.historyOpen);
  const setHistoryOpen = useUi((s) => s.setHistoryOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);
  const viewMode = useUi((s) => s.viewMode);
  const setViewMode = useUi((s) => s.setViewMode);
  const renaming = useUi((s) => s.renaming);
  const setRenaming = useUi((s) => s.setRenaming);

  useEffect(() => {
    if (doc.data) document.title = `${doc.data.title || 'Untitled'} — trupperMD`;
  }, [doc.data?.title]);

  // Each tab remembers where you were scrolled: restore once the editor is in, save on the way out.
  const loaded = !!doc.data;
  useEffect(() => {
    if (!loaded) return;
    const canvas = document.getElementById('doc-canvas');
    const top = useTabs.getState().scroll[id];
    if (canvas && top) requestAnimationFrame(() => requestAnimationFrame(() => (canvas.scrollTop = top)));
    return () => {
      if (canvas) useTabs.getState().saveScroll(id, canvas.scrollTop);
    };
  }, [id, loaded]);

  // A tab whose document no longer exists (deleted elsewhere) closes itself.
  const missing = doc.error instanceof ApiError && doc.error.status === 404;
  useEffect(() => {
    if (!missing) return;
    const next = useTabs.getState().close(id);
    navigate(next ? `/d/${next}` : '/', true);
  }, [missing, id]);

  if (doc.isError) {
    return (
      <main className="main" id="main" tabIndex={-1}>
        <TabBar activeId={id} />
        <div className="empty-state">
          {missing ? (
            <>
              <h2>Document not found</h2>
              <p>It may have been deleted.</p>
            </>
          ) : (
            <>
              <h2>Couldn’t load this document</h2>
              <p>{doc.error instanceof Error ? doc.error.message : 'Check your connection and try again.'}</p>
              <Button variant="secondary" onClick={() => void doc.refetch()}>
                Try again
              </Button>
            </>
          )}
        </div>
      </main>
    );
  }
  return (
    <>
      <main className="main" id="main" tabIndex={-1}>
        <TabBar activeId={id} />
        <header className="topbar">
          {renaming?.id === id && renaming.origin === 'topbar' && doc.data ? (
            <RenameField className="topbar-rename" id={id} current={doc.data.title} onDone={() => setRenaming(null)} />
          ) : (
            <div
              className="topbar-title"
              title="Double-click to rename"
              data-testid="topbar-title"
              onDoubleClick={() => setRenaming({ id, origin: 'topbar' })}
            >
              {doc.data?.title || 'Untitled'}
            </div>
          )}
          <StatusChip />
          <div className="topbar-spacer" />
          <IconButton
            label={
              viewMode === 'preview' ? 'Current view: reading. Click to edit' : 'Current view: editing. Click to read'
            }
            shortcut={SHORTCUTS.reading}
            onClick={() => setViewMode(viewMode === 'preview' ? 'edit' : 'preview')}
            data-testid="reading-toggle"
          >
            {viewMode === 'preview' ? <Pencil size={17} /> : <BookOpen size={17} />}
          </IconButton>
          <ThemeMenu />
          <IconButton
            className="hide-narrow"
            label="Keyboard shortcuts"
            shortcut={SHORTCUTS.shortcuts[0]}
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard size={17} />
          </IconButton>
          <IconButton
            label="Version history"
            shortcut={SHORTCUTS.history}
            active={historyOpen}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            <History size={17} />
          </IconButton>
          <ExportControls documentId={id} />
        </header>
        <div className="canvas" id="doc-canvas">
          <div className="sheet">
            {doc.data ? <Editor key={doc.data.id} doc={doc.data} /> : <div className="sheet-loading" />}
          </div>
        </div>
      </main>
      {historyOpen && (
        <Suspense fallback={<aside className="side-panel" />}>
          <HistoryPanel documentId={id} onClose={() => setHistoryOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

let autoOpened = false;

function Home() {
  const docs = useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
  const tabIds = useTabs((s) => s.ids);
  const lastActive = useTabs((s) => s.active);
  useEffect(() => {
    // Reopen the last tab; with none open, open the newest document once per page load only
    // (closing every tab on purpose must not bounce you back into a document).
    const resume = lastActive && tabIds.includes(lastActive) ? lastActive : tabIds[0];
    if (resume) return navigate(`/d/${resume}`, true);
    const first = docs.data?.[0];
    if (first && !autoOpened) {
      autoOpened = true;
      navigate(`/d/${first.id}`, true);
    }
  }, [docs.data, tabIds, lastActive]);
  useEffect(() => {
    document.title = 'trupperMD';
  }, []);
  const none = docs.data && docs.data.length === 0;
  return (
    <main className="main" id="main" tabIndex={-1}>
      <TabBar activeId={null} />
      <div className="empty-state">
        <h1>{none ? 'Write your first document' : docs.data ? 'No document open' : ' '}</h1>
        {none && <p>Create a document or import markdown with images from the sidebar.</p>}
        {docs.data && !none && <p>Pick a document from the sidebar, or press + to start a new one.</p>}
      </div>
    </main>
  );
}

function Shell() {
  const id = useDocumentId();
  const annotator = useUi((s) => s.annotator);
  const closeAnnotator = useUi((s) => s.closeAnnotator);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const setSidebarOpen = useUi((s) => s.setSidebarOpen);
  const setHistoryOpen = useUi((s) => s.setHistoryOpen);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);

  // The narrow-screen drawer closes when a document is chosen and on Escape (unless a menu, dialog
  // or the search box already used that Escape).
  useDrawer();
  useEffect(() => setSidebarOpen(false), [id, setSidebarOpen]);
  useEffect(() => {
    if (!sidebarOpen) return;
    const onEsc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && setSidebarOpen(false);
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [sidebarOpen, setSidebarOpen]);

  // Any way of opening a document (sidebar, create, duplicate, import, link) gets a tab.
  useEffect(() => {
    if (id) {
      autoOpened = true; // a document has been shown: closing every tab later must not reopen one
      useTabs.getState().activate(id);
    }
  }, [id]);
  const docList = useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
  useEffect(() => {
    if (!docList.data || docList.isFetching) return;
    const exist = new Set(docList.data.map((d) => d.id));
    const gone = useTabs.getState().ids.filter((t) => !exist.has(t) && t !== id);
    if (gone.length) useTabs.getState().forget(gone);
  }, [docList.data, docList.isFetching, id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const modKey = isMac ? e.metaKey : e.ctrlKey;
      const ui = useUi.getState();
      if (e.key === 'F2' && ui.editor && !ui.annotator && !ui.renaming) {
        e.preventDefault();
        ui.setRenaming({ id: ui.editor.documentId, origin: 'topbar' });
        return;
      }
      if (modKey && e.shiftKey && !e.altKey && e.code === 'KeyH' && !ui.annotator) {
        e.preventDefault();
        setHistoryOpen(!ui.historyOpen);
        return;
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && !ui.annotator) {
        // Tabs: ⌥1–9 jump (9 = last), ⌥⇧[ / ⌥⇧] previous / next, ⌥W close.
        const tabs = useTabs.getState();
        const digit = /^Digit([1-9])$/.exec(e.code);
        let target: string | null | undefined;
        if (digit && !e.shiftKey) target = tabByNumber(tabs.ids, Number(digit[1]));
        else if (e.shiftKey && e.code === 'BracketRight') target = neighbourTab(tabs.ids, tabs.active, 1);
        else if (e.shiftKey && e.code === 'BracketLeft') target = neighbourTab(tabs.ids, tabs.active, -1);
        else if (!e.shiftKey && e.code === 'KeyW' && tabs.active) {
          e.preventDefault();
          const next = tabs.close(tabs.active);
          navigate(next ? `/d/${next}` : '/');
          return;
        }
        if ((digit && !e.shiftKey) || (e.shiftKey && (e.code === 'BracketRight' || e.code === 'BracketLeft'))) {
          e.preventDefault();
          if (target && target !== tabs.active) navigate(`/d/${target}`);
          return;
        }
      }
      if (modKey && !e.altKey && e.code === 'KeyF' && !ui.annotator) {
        if (e.shiftKey) {
          e.preventDefault();
          // Only the narrow layout has a drawer to open; on wide screens the sidebar is always there.
          useUi.setState((s) => ({
            sidebarTab: 'search',
            searchFocus: s.searchFocus + 1,
            ...(isNarrow() ? { sidebarOpen: true } : {}),
          }));
          return;
        }
        if (ui.editor) {
          e.preventDefault();
          const sel = window.getSelection()?.toString().trim() ?? '';
          ui.openFind(sel && sel.length <= 100 && !sel.includes('\n') ? sel : undefined);
          return;
        }
      }
      if (modKey && !e.altKey && e.code === 'Slash') {
        e.preventDefault();
        setShortcutsOpen(!ui.shortcutsOpen);
        return;
      }
      if (modKey && e.shiftKey && !e.altKey && e.code === 'KeyE' && !ui.annotator && ui.editor) {
        e.preventDefault();
        ui.setViewMode(ui.viewMode === 'preview' ? 'edit' : 'preview');
        return;
      }
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (e.key === '?' && !typing && !ui.shortcutsOpen) {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setHistoryOpen, setShortcutsOpen]);

  return (
    <div
      className="app"
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      style={{ '--sidebar-w': `${sidebarWidth}px` } as CSSProperties}
    >
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          const ed = useUi.getState().editor;
          if (ed) {
            e.preventDefault();
            ed.focus();
          }
        }}
      >
        Skip to content
      </a>
      <Sidebar activeId={id} />
      {sidebarOpen && (
        <button
          className="sidebar-scrim"
          aria-label="Close document list"
          tabIndex={-1}
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {id ? <DocumentScreen key={id} id={id} /> : <Home />}
      {annotator && (
        <Suspense fallback={<div className="annotator-loading" />}>
          <Annotator
            key={annotator.imageId}
            imageId={annotator.imageId}
            originRect={annotator.originRect}
            onClose={closeAnnotator}
          />
        </Suspense>
      )}
      <ShortcutsDialog />
    </div>
  );
}

function ThemedToaster() {
  const theme = useTheme((s) => s.theme);
  return <Toaster position="bottom-right" theme={theme} toastOptions={{ className: 'toast' }} />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider>
        <Shell />
        <ThemedToaster />
      </Tooltip.Provider>
    </QueryClientProvider>
  );
}
