import { toast } from 'sonner';
import { findImages, preserveSerialize } from '@truppermd/markdown';
import { imageIdFromUrl, type DocumentDto } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys, queryClient } from '../api/queryClient.ts';
import { useUi, type SaveStatus, type ViewMode } from '../state/store.ts';
import { readDraft, type Draft } from '../sync/draftStore.ts';
import { SaveEngine } from '../sync/saveEngine.ts';
import { TabCoordinator, type SavedMessage } from '../sync/tabCoordinator.ts';
import { createEditor, type InkEditor } from './createEditor.ts';
import { parkHistory, takeHistory } from './historyStore.ts';
import { cleanEmittedMarkdown } from './markdownCleanup.ts';

export type BannerState =
  /** `stale`: the server moved on (newer rev) since the draft was written. */
  { kind: 'recovered'; draft: Draft; stale: boolean } | { kind: 'conflict' } | { kind: 'readonly' } | null;

const PREFETCH_BUDGET_MS = 1200;

/**
 * One open document: Milkdown editor + source-preserving serialisation + autosave + draft +
 * multi-tab coordination. The document itself lives only in ProseMirror (never React state).
 */
export class EditorSession {
  private editor: InkEditor | null = null;
  private readonly engine: SaveEngine;
  private readonly tabs: TabCoordinator;
  /** Baseline for preserveSerialize: the markdown as last loaded from / saved to the server. */
  private original: string;
  private title: string;
  private destroyed = false;
  private banner: BannerState = null;
  private wasFollower = false;
  /** Another tab owns editing: every view is read-only here. */
  private follower = false;
  private mode: ViewMode = 'edit';
  private readonly container: HTMLDivElement;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly doc: DocumentDto,
    host: HTMLElement,
    private readonly setBannerUi: (b: BannerState) => void,
  ) {
    this.original = doc.markdown;
    this.title = doc.title;
    this.container = document.createElement('div');
    this.container.className = 'ink-editor-root';
    host.appendChild(this.container);
    this.engine = new SaveEngine({
      docId: doc.id,
      markdown: doc.markdown,
      rev: doc.rev,
      onStatus: (s) => this.status(s),
      onSaved: (dto, markdown) => this.onSaved(dto, markdown),
      onConflict: () => this.setBanner({ kind: 'conflict' }),
    });
    this.tabs = new TabCoordinator(doc.id, {
      onLeader: (leader) => this.onLeader(leader),
      onRemoteSaved: (msg) => void this.onRemoteSaved(msg),
    });
  }

  async start() {
    const ui = useUi.getState();
    ui.setDocRev(this.doc.rev);
    ui.setSaveStatus({ kind: 'saved', at: Date.parse(this.doc.updatedAt) || Date.now() });

    await this.prefetchImages();
    if (this.destroyed) return;
    const editor = await createEditor({
      root: this.container,
      docId: this.doc.id,
      markdown: this.doc.markdown,
      onDocChanged: () => this.onChange(),
    });
    if (this.destroyed) {
      await editor.destroy();
      return;
    }
    this.editor = editor;
    const saved = takeHistory(this.doc.id);
    if (saved) editor.restoreHistory(saved);
    this.applyMode(null);

    useUi.getState().setEditor({
      documentId: this.doc.id,
      flush: () => this.flush(),
      reload: (markdown, rev) => this.reload(markdown, rev, true),
      focus: () => this.editor?.focus(),
      find: editor.find,
    });

    this.tabs.start();
    this.listen();
    if (!this.doc.markdown.trim()) editor.focus();

    const draft = await readDraft(this.doc.id);
    if (this.destroyed) return;
    if (draft && draft.markdown !== this.doc.markdown)
      this.setBanner({ kind: 'recovered', draft, stale: draft.baseRev < this.engine.rev });
    else if (draft) this.engine.draft.clear();
  }

  // ---- view modes ----------------------------------------------------------------------

  /** Edit = Live Preview, preview = Reading view (read-only). */
  setViewMode(mode: ViewMode) {
    if (mode === this.mode) return;
    const prev = this.mode;
    this.mode = mode;
    if (this.editor && !this.destroyed) this.applyMode(prev);
  }

  private applyMode(prev: ViewMode | null) {
    const editor = this.editor;
    if (!editor) return;
    const mode = this.mode;
    this.container.dataset.mode = mode;
    // Follower tabs are fully inert: even Reading view's task checkboxes would write a draft/edit.
    editor.setReadonly(this.follower || mode !== 'edit', !this.follower);
    editor.setLiveMarkers(mode === 'edit');
    if (prev === 'preview' && mode === 'edit') editor.focus();
  }

  // ---- banner actions -------------------------------------------------------------------

  async keepRecovered() {
    if (this.banner?.kind !== 'recovered' || !this.editor) return;
    const { draft, stale } = this.banner;
    if (this.follower) {
      toast.error('Another tab is editing this document', { description: 'Click “Edit here” first.' });
      return;
    }
    // The draft was written against an older revision, or the user already typed on top of the
    // loaded text: either way applying it replaces content that exists nowhere else. Put the
    // current state into version history first so nothing is silently overwritten.
    if (stale || this.engine.dirty) {
      try {
        await this.flush();
        await api.createVersion(this.doc.id, 'Before recovered changes');
      } catch (e) {
        toast.error('Couldn’t keep the recovered changes', { description: (e as Error).message });
        return;
      }
      if (this.destroyed || this.banner?.kind !== 'recovered' || !this.editor) return;
    }
    this.setBanner(null);
    // Baseline stays the server markdown: unchanged blocks keep their server bytes.
    this.editor.crepe.setMarkdown(draft.markdown);
    this.onChange();
    toast.success('Recovered changes restored');
  }

  discardRecovered() {
    if (this.banner?.kind !== 'recovered') return;
    this.setBanner(null);
    if (!this.engine.dirty) this.engine.draft.clear();
  }

  async loadLatest() {
    try {
      const doc = await api.getDocument(this.doc.id);
      if (this.destroyed) return;
      this.reload(doc.markdown, doc.rev, false);
      this.setBanner(this.tabs.isLeader ? null : { kind: 'readonly' });
    } catch (e) {
      toast.error('Couldn’t load the latest version', { description: (e as Error).message });
    }
  }

  async keepMine() {
    if (this.follower) {
      toast.error('Another tab is editing this document', {
        description: 'Click “Edit here” first, then keep your version.',
      });
      return;
    }
    try {
      await this.engine.forceSave(this.current());
      this.setBanner(null);
      toast.success('Your version was saved', { description: 'The other version is kept in version history.' });
    } catch (e) {
      toast.error('Couldn’t save your version', { description: (e as Error).message });
    }
  }

  editHere() {
    this.tabs.steal();
  }

  // ---- internals -----------------------------------------------------------------------

  private current(): string {
    const md = cleanEmittedMarkdown(this.editor?.getMarkdown() ?? this.engine.saved, this.original);
    try {
      return preserveSerialize(this.original, md);
    } catch {
      return md;
    }
  }

  private onChange() {
    if (!this.editor || this.destroyed) return;
    this.engine.update(this.current());
  }

  private async flush(): Promise<number> {
    this.onChange();
    return this.engine.flush();
  }

  private reload(markdown: string, rev: number, announce: boolean) {
    if (!this.editor) return;
    this.original = markdown;
    this.engine.reset(markdown, rev);
    this.editor.replace(markdown);
    // The recovered draft was based on the text we just replaced (and reset() dropped it).
    if (this.banner?.kind === 'recovered') this.setBanner(null);
    useUi.getState().setDocRev(rev);
    queryClient.setQueryData<DocumentDto>(keys.document(this.doc.id), (d) => (d ? { ...d, markdown, rev } : d));
    if (announce) this.tabs.announce(rev, markdown);
    void queryClient.invalidateQueries({ queryKey: keys.documents });
  }

  private onSaved(dto: DocumentDto, markdown: string) {
    this.original = markdown;
    if (!this.destroyed) useUi.getState().setDocRev(dto.rev);
    this.tabs.announce(dto.rev, markdown);
    queryClient.setQueryData<DocumentDto>(keys.document(this.doc.id), (d) =>
      d ? { ...d, title: dto.title, rev: dto.rev, updatedAt: dto.updatedAt } : d,
    );
    if (dto.title !== this.title) {
      this.title = dto.title;
      void queryClient.invalidateQueries({ queryKey: keys.documents });
    }
  }

  private async onRemoteSaved(msg: SavedMessage) {
    if (!this.editor || msg.rev <= this.engine.rev) return;
    this.onChange();
    if (this.engine.dirty) {
      this.engine.markConflict();
      this.setBanner({ kind: 'conflict' });
      return;
    }
    let markdown = msg.markdown;
    if (markdown === undefined) {
      try {
        markdown = (await api.getDocument(this.doc.id)).markdown;
      } catch {
        return;
      }
    }
    if (this.destroyed || msg.rev <= this.engine.rev) return;
    this.reload(markdown, msg.rev, false);
  }

  private onLeader(leader: boolean) {
    if (!this.editor || this.destroyed) return;
    if (!leader) {
      this.wasFollower = true;
      this.onChange();
      this.engine.setReadonly(true);
      this.follower = true;
      this.applyMode(this.mode);
      if (this.banner?.kind !== 'conflict') this.setBanner({ kind: 'readonly' });
      return;
    }
    const resume = () => {
      if (!this.editor || this.destroyed) return;
      this.engine.setReadonly(false);
      this.follower = false;
      this.applyMode(this.mode);
      if (this.banner?.kind === 'readonly') this.setBanner(null);
    };
    if (!this.wasFollower) return resume();
    // We may have missed broadcasts: catch up with the server before editing. Unsaved local
    // edits are never thrown away: if there are any and the server moved on, it is a conflict.
    let conflict = false;
    void api
      .getDocument(this.doc.id)
      .then((doc) => {
        if (this.destroyed || doc.rev <= this.engine.rev) return;
        if (this.engine.dirty) conflict = true;
        else this.reload(doc.markdown, doc.rev, false);
      })
      .catch(() => {})
      .finally(() => {
        resume();
        if (conflict && !this.destroyed) {
          this.engine.markConflict();
          this.setBanner({ kind: 'conflict' });
        }
      });
  }

  private status(s: SaveStatus) {
    if (this.destroyed) return;
    useUi.getState().setSaveStatus(s);
  }

  private setBanner(b: BannerState) {
    this.banner = b;
    if (!this.destroyed) this.setBannerUi(b);
  }

  private listen() {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        this.onChange();
        this.engine.flushOnHide(false);
      }
    };
    const onPageHide = () => {
      this.onChange();
      this.engine.flushOnHide(true);
    };
    const onOnline = () => this.engine.online();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    this.cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
    });
  }

  private async prefetchImages() {
    const ids = new Set<string>();
    try {
      for (const img of findImages(this.doc.markdown)) {
        const id = imageIdFromUrl(img.url);
        if (id) ids.add(id);
      }
    } catch {
      return;
    }
    if (!ids.size) return;
    // Image boxes reserve their aspect ratio from the DTO: having them before the first paint
    // means no layout shift. Bounded so a slow server never blocks the editor.
    const all = Promise.allSettled(
      [...ids].map((id) => queryClient.prefetchQuery({ queryKey: keys.image(id), queryFn: () => api.getImage(id) })),
    );
    await Promise.race([all, new Promise((r) => setTimeout(r, PREFETCH_BUDGET_MS))]);
  }

  destroy() {
    if (this.destroyed) return;
    // Save whatever is pending for this document before letting go (doc switch).
    this.onChange();
    const pending = this.engine.dirty ? this.engine.flush().catch(() => undefined) : Promise.resolve();
    this.destroyed = true;
    this.cleanups.forEach((fn) => fn());
    const ui = useUi.getState();
    if (ui.editor?.documentId === this.doc.id) ui.setEditor(null);
    const editor = this.editor;
    this.editor = null;
    const history = editor?.captureHistory();
    if (history) parkHistory(this.doc.id, history);
    // The engine already holds the serialised markdown, so the view can go right away.
    this.container.style.display = 'none';
    void (editor ? editor.destroy().catch(() => undefined) : Promise.resolve()).finally(() => this.container.remove());
    // Keep the tab lock and channel until the last save has landed: `onSaved` announces it to other tabs.
    void pending.finally(() => {
      this.tabs.dispose();
      this.engine.dispose();
    });
  }
}
