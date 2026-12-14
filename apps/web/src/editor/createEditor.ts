import { Crepe } from '@milkdown/crepe';
import { toast } from 'sonner';
import { syntaxHighlighting } from '@codemirror/language';
import { EditorView as CMView } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import {
  commandsCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  remarkStringifyOptionsCtx,
  type CmdKey,
} from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/kit/ctx';
import {
  clearTextInCurrentBlockCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark';
import { remarkGFMPlugin, toggleStrikethroughCommand, toggleTaskListCommand } from '@milkdown/kit/preset/gfm';
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip';
import { keymap } from '@milkdown/kit/prose/keymap';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose, replaceAll } from '@milkdown/kit/utils';
import { languages } from '@truppermd/highlight';
import { STRINGIFY_OPTIONS } from '@truppermd/markdown';
import {
  adoptForeignImages,
  handleImageDrop,
  handleImagePaste,
  insertImageFiles,
  separateDuplicateImages,
  touchesImages,
  type ImageHost,
} from './images/insert.ts';
import { imageBlockPlugins, openAnnotatorFor, refreshImageViews, selectedImage } from './images/imageNode.tsx';
import { abortUploadsFor, pickImageFiles } from './images/uploads.ts';
import { breakHandler, handleTableKey, tableCellBreaks } from './tableKeys.ts';
import { attachLinkOpening } from './links.ts';
import { keepLineHandlesAlive } from './tableHandles.ts';
import { keepSemantics } from './a11y.ts';
import { tableSelectionEdges } from './tableSelection.ts';
import { createFindController, findPlugin, type FindController, type FindSummary } from './find.ts';
import { rehydrateHistory, sameDoc, type SavedHistory } from './historyStore.ts';
import { homeInHeading, liveMarkers, LIVE_MARKERS_REFRESH } from './liveMarkers.ts';

const imageIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M19 5V19H5V5H19ZM19 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H19C20.1 21 21 20.1 21 19V5C21 3.9 20.1 3 19 3ZM14.14 11.86L11.14 15.73L9 13.14L6 17H18L14.14 11.86Z"/></svg>';

export interface InkEditor {
  crepe: Crepe;
  view(): EditorView | null;
  getMarkdown(): string;
  /** Replace the whole document (fresh state: history cleared). */
  replace(markdown: string): void;
  /** `tasks`: keep task-list checkboxes clickable while read-only (Reading view, not follower tabs). */
  setReadonly(readonly: boolean, tasks?: boolean): void;
  /** Show markdown syntax on the line(s) being edited (only while the view is editable). */
  setLiveMarkers(on: boolean): void;
  focus(): void;
  find: FindController;
  /** Undo/redo stacks of this editor (for per-tab history). */
  captureHistory(): SavedHistory | null;
  /** Re-install saved stacks; only applies when the document is identical. Returns whether it did. */
  restoreHistory(saved: SavedHistory): boolean;
  pickImages(): Promise<void>;
  destroy(): Promise<void>;
}

export interface CreateEditorOptions {
  root: HTMLElement;
  docId: string;
  markdown: string;
  /** Called (at most once per frame) after any transaction that changed the document. */
  onDocChanged(): void;
}

/** prosemirror-history does not export its plugin key; its plugin's key id starts with "history$". */
function historyPlugin(view: EditorView): Plugin | undefined {
  return view.state.plugins.find((p) => (p as unknown as { key: string }).key.startsWith('history$'));
}

export async function createEditor(o: CreateEditorOptions): Promise<InkEditor> {
  let viewRef: EditorView | null = null;
  const host: ImageHost = { docId: o.docId, view: () => viewRef };
  let markersOn = true;

  const crepe = new Crepe({
    root: o.root,
    defaultValue: o.markdown,
    features: {
      [Crepe.Feature.Latex]: false,
      [Crepe.Feature.ImageBlock]: false,
      [Crepe.Feature.AI]: false,
      [Crepe.Feature.TopBar]: false,
    },
    featureConfigs: {
      [Crepe.Feature.CodeMirror]: {
        languages,
        // No Crepe/oneDark colour theme: Lezer classHighlighter emits tok-* classes styled by
        // doc-style/document.css, exactly like the PDF highlighter.
        theme: [],
        extensions: [syntaxHighlighting(classHighlighter), CMView.lineWrapping],
        searchPlaceholder: 'Search language',
        noResultText: 'No matching language',
        renderLanguage: (language: string) => language || 'text',
      },
      [Crepe.Feature.Placeholder]: { text: 'Type / for commands', mode: 'block' },
      [Crepe.Feature.ListItem]: { orderedListMarkers: ['decimal'] },
      // Native caret only (tinted in editor.css): the virtual caret mispositions on empty lines and doubles up with it.
      [Crepe.Feature.Cursor]: { color: '#4c5d44', width: 2, virtual: false },
      // Click puts the caret in the cell (Typora/Notion); cells are selected by dragging.
      [Crepe.Feature.Table]: { selectCellOnClick: false },
      [Crepe.Feature.LinkTooltip]: { inputPlaceholder: 'Paste or type a link…' },
      [Crepe.Feature.BlockEdit]: {
        advancedGroup: { math: null },
        buildMenu: (builder) => {
          builder.getGroup('advanced').addItem('image', {
            label: 'Image',
            icon: imageIcon,
            onRun: (ctx: Ctx) => {
              ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
              void pickImageFiles().then((files) => files.length && insertImageFiles(host, files));
            },
          });
        },
      },
    },
  });

  const keys = $prose((ctx) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = (key: CmdKey<any>) => () => ctx.get(commandsCtx).call(key);
    return keymap({
      Home: homeInHeading(false),
      'Shift-Home': homeInHeading(true),
      'Mod-Shift-x': call(toggleStrikethroughCommand.key),
      'Mod-k': call(toggleLinkCommand.key),
      'Mod-Shift-7': call(wrapInOrderedListCommand.key),
      'Mod-Shift-8': call(wrapInBulletListCommand.key),
      'Mod-Shift-9': call(toggleTaskListCommand.key),
    });
  });

  const findListeners = new Set<(s: FindSummary) => void>();
  const find = $prose(() => findPlugin((s) => findListeners.forEach((cb) => cb(s))));
  const live = $prose(() => liveMarkers(() => markersOn && !!viewRef?.editable));
  const refreshMarkers = () => viewRef?.dispatch(viewRef.state.tr.setMeta(LIVE_MARKERS_REFRESH, true));

  let frame = 0;
  /** An image block was inserted/replaced since the last frame (only then can duplicates appear). */
  let imagesTouched = false;
  const changes = $prose(
    () =>
      new Plugin({
        key: new PluginKey('TRUPPERMD_CHANGES'),
        appendTransaction: (trs) => {
          if (!imagesTouched && touchesImages(trs)) imagesTouched = true;
          return null;
        },
        view: () => ({
          update: (view, prev) => {
            if (view.state.doc === prev.doc) return;
            if (!frame) {
              frame = requestAnimationFrame(() => {
                frame = 0;
                if (imagesTouched) {
                  imagesTouched = false;
                  void separateDuplicateImages(host);
                }
                o.onDocChanged();
              });
            }
          },
        }),
      }),
  );

  crepe.editor
    .config((ctx) => {
      // New/edited blocks are written in the product's markdown dialect (`-` bullets, `*`
      // emphasis, fenced code), the same options the source-preserving serializer uses.
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        ...STRINGIFY_OPTIONS,
        handlers: { ...prev.handlers, break: breakHandler },
      }));
      // Never pad tables to align pipes (Typora's normalisation trap): edited tables stay compact.
      ctx.set(remarkGFMPlugin.options.key, { tablePipeAlign: false });
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        attributes: {
          class: 'doc-content',
          spellcheck: 'true',
          'data-testid': 'editor',
          'aria-label': 'Document editor',
          'aria-multiline': 'true',
        },
        // Direct props run before every plugin's handlers.
        handlePaste: (view, event) => {
          // Whatever handles the paste (us, Milkdown's clipboard, ProseMirror), adopt images
          // copied from another document once it has landed.
          setTimeout(() => adoptForeignImages(host), 0);
          return handleImagePaste(host, view, event);
        },
        handleDrop: (view, event) => {
          setTimeout(() => adoptForeignImages(host), 0);
          return handleImageDrop(host, view, event as DragEvent);
        },
        handleKeyDown: (view, event) => {
          if (handleTableKey(ctx, view, event)) {
            event.preventDefault();
            return true;
          }
          const sel = selectedImage(view);
          if (!sel || event.metaKey || event.ctrlKey || event.altKey) return false;
          const dom = view.nodeDOM(sel.pos) as HTMLElement | null;
          if (event.key === 'Enter' && sel.imageId && dom && view.editable) {
            event.preventDefault();
            openAnnotatorFor(dom, sel.imageId);
            return true;
          }
          if ((event.key === 'a' || event.key === 'A') && dom && view.editable) {
            event.preventDefault();
            dom.dispatchEvent(new CustomEvent('ink:alt'));
            return true;
          }
          return false;
        },
      }));
    })
    .use(tableCellBreaks)
    .use(tableSelectionEdges)
    .use(imageBlockPlugins(host))
    .use(keys)
    .use(live)
    .use(find)
    .use(changes);

  await crepe.create();
  viewRef = crepe.editor.ctx.get(editorViewCtx);
  // Reading view is read-only, but like Obsidian its task checkboxes stay live:
  // Crepe ignores clicks while the view is not editable, so toggle the item ourselves.
  let taskToggle = true;
  const onTaskClick = (e: Event) => {
    const view = viewRef;
    if (!taskToggle) return;
    const label = (e.target as Element | null)?.closest?.('.label-wrapper');
    if (!view || view.editable || !label) return;
    const li = label.closest('li');
    if (!li) return;
    const inside = view.posAtDOM(li, 0);
    const $pos = view.state.doc.resolve(inside);
    for (let d = $pos.depth; d > 0; d--) {
      const node = $pos.node(d);
      if (node.type.name === 'list_item' && node.attrs.checked != null) {
        e.preventDefault();
        e.stopPropagation();
        view.dispatch(view.state.tr.setNodeAttribute($pos.before(d), 'checked', !node.attrs.checked));
        return;
      }
    }
  };
  viewRef.dom.addEventListener('pointerdown', onTaskClick, true);
  const stopKeepAlive = keepLineHandlesAlive(viewRef.dom);
  const stopSemantics = keepSemantics(viewRef.dom);
  const stopLinks = attachLinkOpening(viewRef.dom, () => !!viewRef?.editable);

  void separateDuplicateImages(host);
  if (import.meta.env.DEV) (window as unknown as { __inkView?: EditorView }).__inkView = viewRef;

  return {
    crepe,
    view: () => viewRef,
    getMarkdown: () => crepe.getMarkdown(),
    replace: (markdown) => crepe.editor.action(replaceAll(markdown, true)),
    setReadonly: (readonly, tasks = true) => {
      taskToggle = tasks;
      crepe.setReadonly(readonly);
      // ProseMirror does not redraw node views when only `editable` changes.
      refreshImageViews(viewRef);
      refreshMarkers();
    },
    setLiveMarkers: (on) => {
      markersOn = on;
      refreshMarkers();
    },
    focus: () => viewRef?.focus(),
    find: createFindController(() => viewRef, findListeners),
    captureHistory: () => {
      const plugin = viewRef && historyPlugin(viewRef);
      return viewRef && plugin ? { doc: viewRef.state.doc, state: plugin.getState(viewRef.state) } : null;
    },
    restoreHistory: (saved) => {
      const view = viewRef;
      const plugin = view && historyPlugin(view);
      if (!view || !plugin || !sameDoc(saved.doc, view.state.doc)) return false;
      try {
        // prosemirror-history adopts `historyState` verbatim from a transaction carrying this meta.
        const historyState = rehydrateHistory(saved.state, view.state.schema);
        view.dispatch(view.state.tr.setMeta((plugin as unknown as { key: string }).key, { historyState }));
        return true;
      } catch (e) {
        console.warn('[editor] could not restore undo history', e);
        return false;
      }
    },
    pickImages: async () => {
      const files = await pickImageFiles();
      if (files.length) insertImageFiles(host, files);
    },
    destroy: async () => {
      if (frame) cancelAnimationFrame(frame);
      const cancelled = abortUploadsFor(o.docId);
      if (cancelled)
        toast.warning(
          `${cancelled} image upload${cancelled === 1 ? '' : 's'} cancelled because the document was closed`,
        );
      stopKeepAlive();
      stopSemantics();
      stopLinks();
      viewRef = null;
      await crepe.destroy();
    },
  };
}
