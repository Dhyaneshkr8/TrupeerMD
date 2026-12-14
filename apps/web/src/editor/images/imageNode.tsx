import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { NodeSelection } from '@milkdown/kit/prose/state';
import type { EditorView, NodeView, NodeViewConstructor } from '@milkdown/kit/prose/view';
import { $nodeSchema, $remark, $view } from '@milkdown/kit/utils';
import { imageIdFromUrl } from '@truppermd/shared';
import { queryClient } from '../../api/queryClient.ts';
import { useUi } from '../../state/store.ts';
import { ImageBlock, type ImageBlockActions } from './ImageBlock.tsx';
import { IMAGE_NODE, replaceImageFile, retryUpload, type ImageHost } from './insert.ts';
import { cancelUpload, disposeUpload, pickImageFiles } from './uploads.ts';

/**
 * Block image node. A paragraph containing exactly one image (`![alt](src "title")`) becomes
 * this block; it serialises back to the same paragraph. Alt text is stored verbatim (no
 * Milkdown "|ratio" suffix), and placeholders that are still uploading (no `src`) serialise
 * to nothing, so a `blob:` URL can never reach the saved markdown.
 */

interface MdNode {
  type: string;
  children?: MdNode[];
  url?: string;
  alt?: string | null;
  title?: string | null;
  position?: unknown;
}

function liftImages(parent: MdNode) {
  const children = parent.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!;
    const img = node.type === 'paragraph' && node.children?.length === 1 ? node.children[0]! : null;
    if (img && img.type === 'image') {
      children[i] = { type: IMAGE_NODE, url: img.url, alt: img.alt, title: img.title, position: node.position };
    } else liftImages(node);
  }
}

const remarkImageBlock = $remark('truppermdImageBlock', () => () => (tree: unknown) => {
  liftImages(tree as MdNode);
});

const imageSchema = $nodeSchema(IMAGE_NODE, () => ({
  inline: false,
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  isolating: true,
  marks: '',
  priority: 100,
  attrs: {
    src: { default: '' },
    alt: { default: '' },
    title: { default: null },
    /** Transient: links the node to an in-memory upload. Never serialised. */
    uploadId: { default: null },
  },
  parseDOM: [
    {
      tag: `img[data-type="${IMAGE_NODE}"]`,
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        return {
          src: el.getAttribute('src') ?? '',
          alt: el.getAttribute('alt') ?? '',
          title: el.getAttribute('title'),
        };
      },
    },
  ],
  toDOM: (node) => [
    'img',
    {
      'data-type': IMAGE_NODE,
      src: node.attrs.src,
      alt: node.attrs.alt,
      ...(node.attrs.title ? { title: node.attrs.title } : {}),
    },
  ],
  parseMarkdown: {
    match: ({ type }) => type === IMAGE_NODE,
    runner: (state, node, type) => {
      state.addNode(type, {
        src: (node.url as string) ?? '',
        alt: (node.alt as string | null) ?? '',
        title: (node.title as string | null) ?? null,
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === IMAGE_NODE,
    runner: (state, node) => {
      if (!node.attrs.src) return; // still uploading: keep it out of the markdown
      state.openNode('paragraph');
      state.addNode('image', undefined, undefined, {
        url: node.attrs.src,
        alt: node.attrs.alt ?? '',
        title: node.attrs.title ?? null,
      });
      state.closeNode();
    },
  },
}));

/** Live image views per editor, so a read-only/edit switch (which ProseMirror does not redraw) can refresh them. */
const liveViews = new WeakMap<EditorView, Set<ImageNodeView>>();

/** Re-render every image block of `view` (call after `view.editable` changed). */
export function refreshImageViews(view: EditorView | null) {
  if (view) for (const v of liveViews.get(view) ?? []) v.refresh();
}

class ImageNodeView implements NodeView {
  dom: HTMLElement;
  private root: Root;
  private selected = false;
  private altRequest = 0;
  private actions: ImageBlockActions;

  constructor(
    private node: PMNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly host: ImageHost,
  ) {
    this.dom = document.createElement('div');
    this.dom.className = 'ink-image';
    this.dom.contentEditable = 'false';
    this.dom.dataset.testid = 'image-block';
    this.dom.addEventListener('ink:alt', () => {
      this.altRequest++;
      this.render();
    });
    this.actions = {
      setAlt: (alt) => this.setAttrs({ alt }),
      remove: () => this.remove(),
      replace: () => {
        if (!this.view.editable) return;
        void pickImageFiles(false).then(([file]) => {
          const pos = this.getPos();
          if (file && pos !== undefined && this.view.editable) replaceImageFile(this.host, pos, file);
        });
      },
      retry: (id) => retryUpload(id),
      cancel: (id) => {
        cancelUpload(id);
        this.remove();
      },
      openAnnotator: (imageId) => {
        if (this.view.editable) openAnnotatorFor(this.dom, imageId);
      },
      focusEditor: () => {
        const pos = this.getPos();
        if (pos !== undefined)
          this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)));
        this.view.focus();
      },
    };
    this.root = createRoot(this.dom);
    let set = liveViews.get(view);
    if (!set) liveViews.set(view, (set = new Set()));
    set.add(this);
    this.render();
  }

  refresh() {
    this.render();
  }

  private render() {
    const a = this.node.attrs;
    this.dom.classList.toggle('is-selected', this.selected);
    this.root.render(
      <QueryClientProvider client={queryClient}>
        <ImageBlock
          src={String(a.src ?? '')}
          alt={String(a.alt ?? '')}
          uploadId={(a.uploadId as string | null) ?? null}
          selected={this.selected}
          editable={this.view.editable}
          altRequest={this.altRequest}
          actions={this.actions}
        />
      </QueryClientProvider>,
    );
  }

  private setAttrs(attrs: Record<string, unknown>) {
    const pos = this.getPos();
    if (pos === undefined || !this.view.editable) return;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, ...attrs }));
  }

  private remove() {
    const pos = this.getPos();
    const id = this.node.attrs.uploadId as string | null;
    if (pos === undefined || !this.view.editable) return;
    this.view.dispatch(this.view.state.tr.delete(pos, pos + this.node.nodeSize));
    if (id) disposeUpload(id);
    this.view.focus();
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode() {
    this.selected = true;
    this.render();
  }

  deselectNode() {
    this.selected = false;
    this.render();
  }

  stopEvent(e: Event) {
    const t = e.target as HTMLElement | null;
    // Buttons/inputs inside the block handle their own events; let ProseMirror select on
    // plain clicks and drag the block.
    return !!t?.closest('button, input, .ink-image-toolbar, .ink-upload-error');
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    liveViews.get(this.view)?.delete(this);
    const root = this.root;
    // Unmounting synchronously during a React render/commit warns; defer it.
    queueMicrotask(() => root.unmount());
  }
}

export function openAnnotatorFor(el: HTMLElement, imageId: string) {
  const frame = el.querySelector('figure.shot') ?? el;
  useUi.getState().openAnnotator({ imageId, originRect: frame.getBoundingClientRect() });
}

/** Image id of the selected image block, if the selection is one. */
export function selectedImage(view: EditorView): { pos: number; node: PMNode; imageId: string | null } | null {
  const sel = view.state.selection;
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== IMAGE_NODE) return null;
  return { pos: sel.from, node: sel.node, imageId: imageIdFromUrl(String(sel.node.attrs.src ?? '')) };
}

export function imageBlockPlugins(host: ImageHost): MilkdownPlugin[] {
  const view = $view(
    imageSchema.node,
    (): NodeViewConstructor => (node, v, getPos) => new ImageNodeView(node, v, getPos, host),
  );
  return [remarkImageBlock, imageSchema, view].flat();
}
