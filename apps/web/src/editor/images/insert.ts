import { Fragment, Slice, type Node as PMNode, type NodeType } from '@milkdown/kit/prose/model';
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import { dropPoint } from '@milkdown/kit/prose/transform';
import type { EditorView } from '@milkdown/kit/prose/view';
import { toast } from 'sonner';
import { imageIdFromUrl, imageUrl, type ImageDto } from '@truppermd/shared';
import { api } from '../../api/client.ts';
import { keys, queryClient, setImage } from '../../api/queryClient.ts';
import { acceptFiles, createUpload, dataUrlToFile, disposeUpload, startUpload, type UploadEntry } from './uploads.ts';

export const IMAGE_NODE = 'image-block';

export interface ImageHost {
  docId: string;
  view(): EditorView | null;
}

function imageType(view: EditorView): NodeType {
  return view.state.schema.nodes[IMAGE_NODE]!;
}

/** Position of the image node carrying `uploadId`, or -1. */
function findUploadNode(doc: PMNode, uploadId: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === IMAGE_NODE && node.attrs.uploadId === uploadId) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

function setAttrsQuiet(view: EditorView, pos: number, attrs: Record<string, unknown>) {
  const node = view.state.doc.nodeAt(pos);
  if (!node) return;
  // Not an undo step of its own: undoing the insertion removes the whole block.
  const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }).setMeta('addToHistory', false);
  view.dispatch(tr);
}

function handlersFor(host: ImageHost) {
  return {
    onDone: (entry: UploadEntry) => {
      const view = host.view();
      if (!view || !entry.dto) return;
      const pos = findUploadNode(view.state.doc, entry.id);
      if (pos < 0) return;
      setAttrsQuiet(view, pos, { src: imageUrl(entry.dto.id), uploadId: null });
    },
    onFail: (entry: UploadEntry) => {
      if (entry.mode !== 'replace') return; // new blocks stay with Retry / Remove
      const view = host.view();
      if (view) {
        const pos = findUploadNode(view.state.doc, entry.id);
        if (pos >= 0) setAttrsQuiet(view, pos, { uploadId: null });
      }
      disposeUpload(entry.id);
    },
  };
}

/**
 * Block boundary for inserting at the cursor: replaces an empty paragraph, otherwise inserts
 * before/after the current textblock (splitting it when the cursor is mid-text). Returns the
 * transaction and the insertion position.
 */
function boundaryAtSelection(view: EditorView, type: NodeType): { tr: Transaction; from: number; to: number } {
  let tr = view.state.tr;
  if (!tr.selection.empty) tr = tr.deleteSelection();
  const $from = tr.selection.$from;
  let from: number;
  let to: number;
  if (!$from.parent.isTextblock) {
    from = to = $from.pos;
  } else if ($from.parent.content.size === 0 && $from.parent.type.name === 'paragraph') {
    from = $from.before();
    to = $from.after();
  } else if ($from.parentOffset === 0) {
    from = to = $from.before();
  } else if ($from.parentOffset === $from.parent.content.size) {
    from = to = $from.after();
  } else {
    // Split the textblock; the boundary between the two halves sits right after the old caret.
    tr = tr.split($from.pos);
    from = to = $from.pos + 1;
  }
  // Climb out of containers that cannot hold an image block (e.g. table cells).
  for (let guard = 0; guard < 8; guard++) {
    const $b = tr.doc.resolve(from);
    const idx = $b.index();
    if ($b.parent.canReplaceWith(idx, from === to ? idx : idx + 1, type)) break;
    if ($b.depth === 0) break;
    from = to = $b.after();
  }
  return { tr, from, to };
}

/** Insert one placeholder block per accepted file (in order) and start the uploads. */
export function insertImageFiles(host: ImageHost, files: File[], dropPos?: number) {
  const view = host.view();
  if (!view || !view.editable) return;
  const accepted = acceptFiles(files);
  if (!accepted.length) return;
  const type = imageType(view);
  const entries = accepted.map((f) => createUpload(host.docId, f, 'insert', handlersFor(host)));
  const nodes = entries.map((e) => type.create({ src: '', alt: '', title: null, uploadId: e.id }));
  const fragment = Fragment.from(nodes);

  let tr: Transaction;
  let at: number;
  if (dropPos !== undefined) {
    tr = view.state.tr;
    at = dropPoint(tr.doc, dropPos, new Slice(fragment, 0, 0)) ?? dropPos;
    tr.insert(at, fragment);
  } else {
    const b = boundaryAtSelection(view, type);
    tr = b.tr;
    at = b.from;
    tr.replaceWith(b.from, b.to, fragment);
  }
  // Leave the caret in a paragraph after the images so typing continues naturally.
  let end = at + fragment.size;
  const after = tr.doc.resolve(end).nodeAfter;
  if (!after || !after.isTextblock) {
    const para = view.state.schema.nodes.paragraph!.create();
    const $end = tr.doc.resolve(end);
    if ($end.parent.canReplaceWith($end.index(), $end.index(), para.type)) tr.insert(end, para);
  }
  end = Math.min(end + 1, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(end)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  for (const e of entries) startUpload(e.id);
}

/** Replace the image of an existing block; the old src stays in the markdown until upload succeeds. */
export function replaceImageFile(host: ImageHost, pos: number, file: File) {
  const view = host.view();
  if (!view) return;
  const [accepted] = acceptFiles([file]);
  if (!accepted) return;
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== IMAGE_NODE) return;
  const entry = createUpload(host.docId, accepted, node.attrs.src ? 'replace' : 'insert', handlersFor(host));
  setAttrsQuiet(view, pos, { uploadId: entry.id });
  startUpload(entry.id);
}

/** Retry a failed placeholder upload. */
export function retryUpload(uploadId: string) {
  startUpload(uploadId);
}

/** ProseMirror `handlePaste` (direct prop, so it runs before plugin handlers). */
export function handleImagePaste(host: ImageHost, view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data || !view.editable) return false;
  const files = Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'));
  const html = data.getData('text/html');
  const text = data.getData('text/plain');

  if (files.length) {
    // Rich content that merely *includes* a rendering of itself (Word/Sheets) should paste as text.
    const htmlText = html ? (new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim() ?? '') : '';
    if (!htmlText || !text.trim()) {
      event.preventDefault();
      insertImageFiles(host, files);
      return true;
    }
  }

  if (html && /<img[^>]+src\s*=\s*["']?data:image\//i.test(html)) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const extracted: File[] = [];
    doc.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') ?? '';
      if (!src.startsWith('data:')) return;
      const f = dataUrlToFile(src, extracted.length);
      if (f) extracted.push(f);
      img.remove();
    });
    event.preventDefault();
    const rest = doc.body.innerHTML.trim();
    if (rest && doc.body.textContent?.trim()) view.pasteHTML(rest, event);
    if (extracted.length) insertImageFiles(host, extracted);
    return true;
  }
  return false;
}

/** ProseMirror `handleDrop` for files dragged in from the OS. */
export function handleImageDrop(host: ImageHost, view: EditorView, event: DragEvent): boolean {
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (!files.length) return false;
  event.preventDefault();
  const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
  insertImageFiles(host, files, pos);
  return true;
}

const cloning = new Set<string>();

/**
 * After a paste/drop: images that belong to another document (copied across docs) are cloned
 * into this one and their src rewritten, so edits in one document never leak into another.
 */
export function adoptForeignImages(host: ImageHost) {
  const view = host.view();
  if (!view) return;
  const ids = new Set<string>();
  view.state.doc.descendants((node) => {
    if (node.type.name === IMAGE_NODE) {
      const id = imageIdFromUrl(String(node.attrs.src ?? ''));
      if (id) ids.add(id);
    }
    return true;
  });
  for (const id of ids) {
    // Claim the id synchronously: two quick pastes must not both clone it.
    if (cloning.has(id)) continue;
    cloning.add(id);
    void (async () => {
      try {
        let dto: ImageDto;
        try {
          dto = await queryClient.fetchQuery({ queryKey: keys.image(id), queryFn: () => api.getImage(id) });
        } catch {
          return;
        }
        if (dto.documentId === host.docId) return;
        const copy = await api.cloneImage(id, host.docId);
        setImage(copy);
        const v = host.view();
        if (!v) return;
        const from = imageUrl(id);
        const tr = v.state.tr;
        v.state.doc.descendants((node, pos) => {
          if (node.type.name === IMAGE_NODE && node.attrs.src === from)
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: imageUrl(copy.id) });
          return true;
        });
        if (tr.docChanged) v.dispatch(tr.setMeta('addToHistory', false));
      } catch {
        toast.error('Couldn’t copy that image into this document');
      } finally {
        cloning.delete(id);
      }
    })();
  }
}

/** Whether any step of these transactions inserts or replaces an image block (cheap: looks at step slices only). */
export function touchesImages(trs: readonly Transaction[]): boolean {
  for (const tr of trs) {
    if (!tr.docChanged) continue;
    for (const step of tr.steps) {
      const slice = (step as { slice?: Slice }).slice;
      if (!slice) continue;
      let hit = false;
      slice.content.descendants((n) => {
        if (n.type.name === IMAGE_NODE) hit = true;
        return !hit;
      });
      if (hit) return true;
    }
  }
  return false;
}

const separating = new Set<string>();
/** Backoff after a failed clone (offline, 5xx): no retry (and no repeated toast) for a while. */
const SEPARATE_RETRY_MS = 30_000;
const separateFailedAt = new Map<string, number>();

/**
 * Edits belong to an image id, so two blocks sharing one id would edit each other. Keep the first
 * block on the original and give every later block its own copy (same picture and current edits).
 * Runs after pastes, on load and on any change, so duplicates made by any route get separated.
 */
export async function separateDuplicateImages(host: ImageHost) {
  const view = host.view();
  if (!view || !view.editable || separating.has(host.docId)) return;
  if (Date.now() - (separateFailedAt.get(host.docId) ?? 0) < SEPARATE_RETRY_MS) return;
  const counts = new Map<string, number>();
  view.state.doc.descendants((node) => {
    if (node.type.name === IMAGE_NODE) {
      const id = imageIdFromUrl(String(node.attrs.src ?? ''));
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return true;
  });
  const dupes = [...counts].filter(([, n]) => n > 1);
  if (!dupes.length) return;

  separating.add(host.docId);
  try {
    for (const [id, n] of dupes) {
      const copies = await Promise.all(Array.from({ length: n - 1 }, () => api.cloneImage(id, host.docId)));
      copies.forEach(setImage);
      const v = host.view();
      if (!v) return;
      const tr = v.state.tr;
      let seenFirst = false;
      v.state.doc.descendants((node, pos) => {
        if (node.type.name !== IMAGE_NODE || imageIdFromUrl(String(node.attrs.src ?? '')) !== id) return true;
        if (!seenFirst) seenFirst = true;
        else if (copies.length) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: imageUrl(copies.shift()!.id) });
        return true;
      });
      if (tr.docChanged) v.dispatch(tr.setMeta('addToHistory', false));
    }
  } catch {
    separateFailedAt.set(host.docId, Date.now());
    toast.error('Couldn’t separate a duplicated screenshot');
  } finally {
    separating.delete(host.docId);
  }
}
