import { create } from 'zustand';
import { clampSidebarWidth, loadSidebarWidth, saveSidebarWidth } from './sidebarWidth.ts';

export type SaveStatus =
  | { kind: 'saved'; at: number }
  | { kind: 'dirty' }
  | { kind: 'saving' }
  | { kind: 'offline'; retryAt: number | null }
  | { kind: 'error'; message: string }
  | { kind: 'conflict' }
  | { kind: 'readonly' };

export interface AnnotatorRequest {
  imageId: string;
  /** Element the annotator animates from (image block rect). */
  originRect?: DOMRect | null;
}

/**
 * Editor bridge registered by the active editor so app chrome (export, history) can talk to it
 * without the document living in React state.
 */
export interface EditorBridge {
  documentId: string;
  find: import('../editor/find.ts').FindController;
  /** Persist everything pending; resolves with the saved server rev. */
  flush(): Promise<number>;
  /** Replace the document content (after restore / external reload). */
  reload(markdown: string, rev: number): void;
  focus(): void;
}

/** Obsidian's two views: Live Preview (edit) and Reading (preview). */
export type ViewMode = 'edit' | 'preview';

/** Where a document's name is being edited inline. */
export interface RenameTarget {
  id: string;
  origin: 'sidebar' | 'topbar';
}

/** Below this width the document list is a drawer (keep in step with the CSS breakpoint in styles.css). */
export const NARROW_QUERY = '(max-width: 860px)';
const narrowMedia = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null;

export type SidebarTab = 'files' | 'bookmarks' | 'search';

interface UiState {
  sidebarTab: SidebarTab;
  setSidebarTab(t: SidebarTab): void;
  /** Width of the document sidebar in px (wide layouts; user-resizable, remembered). */
  sidebarWidth: number;
  setSidebarWidth(w: number): void;
  /** Bumped to move focus into the sidebar search box. */
  searchFocus: number;
  /** In-document find bar. `nonce` re-applies the query (e.g. coming from a search result). */
  find: { open: boolean; query: string; nonce: number };
  openFind(query?: string): void;
  closeFind(): void;
  /** Mobile/narrow layout: the sidebar is a drawer. */
  sidebarOpen: boolean;
  setSidebarOpen(open: boolean): void;
  /** Document whose “Bookmark…” dialog is open. */
  bookmarkDialogFor: string | null;
  setBookmarkDialogFor(id: string | null): void;
  renaming: RenameTarget | null;
  setRenaming(target: RenameTarget | null): void;
  viewMode: ViewMode;
  setViewMode(mode: ViewMode): void;
  saveStatus: SaveStatus;
  setSaveStatus(s: SaveStatus): void;
  annotator: AnnotatorRequest | null;
  openAnnotator(r: AnnotatorRequest): void;
  closeAnnotator(): void;
  historyOpen: boolean;
  setHistoryOpen(open: boolean): void;
  shortcutsOpen: boolean;
  setShortcutsOpen(open: boolean): void;
  editor: EditorBridge | null;
  setEditor(b: EditorBridge | null): void;
  /** Server rev of the doc currently in the editor (for export staleness). */
  docRev: number;
  setDocRev(rev: number): void;
}

const savedTab = (): SidebarTab => {
  try {
    const t = localStorage.getItem('truppermd.sidebar.tab');
    return t === 'bookmarks' ? 'bookmarks' : 'files';
  } catch {
    return 'files';
  }
};

export const useUi = create<UiState>((set) => ({
  sidebarTab: savedTab(),
  setSidebarTab: (sidebarTab) => {
    if (sidebarTab !== 'search') {
      try {
        localStorage.setItem('truppermd.sidebar.tab', sidebarTab);
      } catch {
        /* storage unavailable */
      }
    }
    set({ sidebarTab });
  },
  sidebarWidth: loadSidebarWidth(),
  setSidebarWidth: (w) => {
    const sidebarWidth = clampSidebarWidth(w, window.innerWidth);
    saveSidebarWidth(sidebarWidth);
    set({ sidebarWidth });
  },
  searchFocus: 0,
  find: { open: false, query: '', nonce: 0 },
  openFind: (query) => set((s) => ({ find: { open: true, query: query ?? s.find.query, nonce: s.find.nonce + 1 } })),
  closeFind: () => set((s) => ({ find: { ...s.find, open: false } })),
  sidebarOpen: false,
  // The drawer only exists on narrow screens: opening it on a wide one would leave a stale `true` that pops it open on resize.
  setSidebarOpen: (open) => set({ sidebarOpen: open && !!narrowMedia()?.matches }),
  bookmarkDialogFor: null,
  setBookmarkDialogFor: (bookmarkDialogFor) => set({ bookmarkDialogFor }),
  renaming: null,
  setRenaming: (renaming) => set({ renaming }),
  viewMode: 'edit',
  setViewMode: (viewMode) => set({ viewMode }),
  saveStatus: { kind: 'saved', at: Date.now() },
  setSaveStatus: (saveStatus) => set({ saveStatus }),
  annotator: null,
  openAnnotator: (annotator) => set({ annotator }),
  closeAnnotator: () => set({ annotator: null }),
  historyOpen: false,
  setHistoryOpen: (historyOpen) => set({ historyOpen }),
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  editor: null,
  setEditor: (editor) => set({ editor }),
  docRev: 0,
  setDocRev: (docRev) => set({ docRev }),
}));

// Growing the window past the breakpoint closes the drawer, so its state never outlives its layout.
narrowMedia()?.addEventListener('change', (e) => {
  if (!e.matches && useUi.getState().sidebarOpen) useUi.setState({ sidebarOpen: false });
});
