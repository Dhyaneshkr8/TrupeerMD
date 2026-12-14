import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import { MAX_IMAGE_BYTES, type ImageDto } from '@truppermd/shared';
import { api, ApiError } from '../../api/client.ts';
import { setImage } from '../../api/queryClient.ts';

/**
 * In-memory upload registry. Placeholder image nodes carry only an `uploadId`; everything
 * transient (file, blob preview, progress, abort) lives here so it can never leak into the
 * saved markdown.
 */

export type UploadStatus = 'uploading' | 'error' | 'done';

export interface UploadEntry {
  id: string;
  docId: string;
  file: File;
  name: string;
  /** blob: URL used for the local preview. Never written to markdown. */
  previewUrl: string;
  width: number | null;
  height: number | null;
  progress: number;
  status: UploadStatus;
  error: string | null;
  dto: ImageDto | null;
  /** 'insert' = new block (no src until done); 'replace' = existing block keeps its src meanwhile. */
  mode: 'insert' | 'replace';
  controller: AbortController | null;
  onDone: (entry: UploadEntry) => void;
  onFail: (entry: UploadEntry) => void;
}

const entries = new Map<string, UploadEntry>();
const listeners = new Map<string, Set<() => void>>();

function emit(id: string) {
  listeners.get(id)?.forEach((fn) => fn());
}

export const uploads = {
  get: (id: string | null | undefined) => (id ? entries.get(id) : undefined),
  subscribe(id: string, fn: () => void) {
    let set = listeners.get(id);
    if (!set) listeners.set(id, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
    };
  },
  pendingCount(docId: string) {
    let n = 0;
    for (const e of entries.values()) if (e.docId === docId && e.status === 'uploading') n++;
    return n;
  },
};

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ACCEPT_ATTR = ACCEPTED_TYPES.join(',');

/** Client-side validation with friendly toasts; the server validates again. */
export function acceptFiles(files: Iterable<File>): File[] {
  const ok: File[] = [];
  let unsupported = 0;
  let tooBig = 0;
  for (const f of files) {
    if (!ACCEPTED_TYPES.includes(f.type)) unsupported++;
    else if (f.size > MAX_IMAGE_BYTES) tooBig++;
    else ok.push(f);
  }
  if (unsupported)
    toast.error(unsupported === 1 ? 'That file type isn’t supported' : `${unsupported} files aren’t supported`, {
      description: 'Use PNG, JPEG, WebP or GIF images.',
    });
  if (tooBig)
    toast.error(tooBig === 1 ? 'Image is larger than 25 MB' : `${tooBig} images are larger than 25 MB`, {
      description: 'Compress or crop it and try again.',
    });
  return ok;
}

function messageFor(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 413) return 'Image is larger than 25 MB';
    if (e.status === 415) return 'Unsupported or corrupt image';
    if (e.status === 0) return 'You appear to be offline';
    return e.message || 'Upload failed';
  }
  return 'Upload failed';
}

export function createUpload(
  docId: string,
  file: File,
  mode: UploadEntry['mode'],
  handlers: Pick<UploadEntry, 'onDone' | 'onFail'>,
): UploadEntry {
  const entry: UploadEntry = {
    id: nanoid(10),
    docId,
    file,
    name: file.name || 'image.png',
    previewUrl: URL.createObjectURL(file),
    width: null,
    height: null,
    progress: 0,
    status: 'uploading',
    error: null,
    dto: null,
    mode,
    controller: null,
    ...handlers,
  };
  entries.set(entry.id, entry);
  // Natural size for a reserved-aspect preview box (no layout shift when the real image lands).
  const probe = new Image();
  probe.onload = () => {
    entry.width = probe.naturalWidth;
    entry.height = probe.naturalHeight;
    emit(entry.id);
  };
  probe.src = entry.previewUrl;
  return entry;
}

export function startUpload(id: string) {
  const entry = entries.get(id);
  if (!entry) return;
  entry.controller?.abort();
  const controller = new AbortController();
  Object.assign(entry, { status: 'uploading', error: null, progress: 0, controller });
  emit(id);
  api
    .uploadImage(
      entry.docId,
      entry.file,
      entry.name,
      (f) => {
        entry.progress = f;
        emit(id);
      },
      controller.signal,
    )
    .then((dto) => {
      if (controller.signal.aborted) return;
      setImage(dto);
      Object.assign(entry, { status: 'done', dto, progress: 1, controller: null });
      emit(id);
      entry.onDone(entry);
      // Keep the preview around briefly: it sits under the server raster until that has loaded.
      setTimeout(() => disposeUpload(id), 15_000);
    })
    .catch((e: unknown) => {
      if ((e as Error)?.name === 'AbortError' || controller.signal.aborted) return;
      const message = messageFor(e);
      Object.assign(entry, { status: 'error', error: message, controller: null });
      emit(id);
      toast.error(`Couldn’t upload ${entry.name}`, { description: message });
      entry.onFail(entry);
    });
}

export function cancelUpload(id: string) {
  const entry = entries.get(id);
  if (!entry) return;
  entry.controller?.abort();
  disposeUpload(id);
}

/** Stop uploads that belong to a document being closed (their placeholder is gone with the editor). Returns how many were cancelled. */
export function abortUploadsFor(docId: string): number {
  let n = 0;
  for (const e of [...entries.values()]) {
    if (e.docId === docId && e.status === 'uploading') {
      disposeUpload(e.id);
      n++;
    }
  }
  return n;
}

export function disposeUpload(id: string) {
  const entry = entries.get(id);
  if (!entry) return;
  entry.controller?.abort();
  URL.revokeObjectURL(entry.previewUrl);
  entries.delete(id);
  emit(id);
  listeners.delete(id);
}

/** data: URL → File (for HTML pastes that embed images). */
export function dataUrlToFile(dataUrl: string, index: number): File | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i.exec(dataUrl.replace(/\s+/g, ''));
  if (!m) return null;
  try {
    const bin = atob(m[2]!);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const type = m[1]!.toLowerCase();
    const ext = type.split('/')[1]!.replace('jpeg', 'jpg').replace(/\+.*/, '');
    return new File([bytes], `pasted-${index + 1}.${ext}`, { type });
  } catch {
    return null;
  }
}

/** Open the OS file picker for images. */
export function pickImageFiles(multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ACCEPT_ATTR;
    input.multiple = multiple;
    input.style.display = 'none';
    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(Array.from(input.files ?? [])));
    if ('oncancel' in input) input.addEventListener('cancel', () => done([]));
    else {
      // No `cancel` event: when the window regains focus with no selection after a grace period, the dialog was dismissed.
      window.addEventListener('focus', () => setTimeout(() => done([]), 2500), { once: true });
    }
    document.body.appendChild(input);
    input.click();
  });
}
