import type {
  ApiErrorBody,
  BookmarkGroupDto,
  BookmarksDto,
  DocumentDto,
  DocumentSummary,
  ExportJobDto,
  ImageDto,
  ImageEdits,
  PageSize,
  SearchResponseDto,
  VersionDto,
  VersionSummaryDto,
} from '@truppermd/shared';

/** Error with the server's error shape. `status === 0` means network failure. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
  get isConflict() {
    return this.status === 409;
  }
  get isRetryable() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

async function request<T>(method: string, url: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      ...init,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'network', 'You appear to be offline');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    // A proxy/gateway error page is HTML: keep the HTTP status instead of surfacing a SyntaxError.
    if (res.ok) throw new ApiError(res.status, 'bad_response', 'The server sent an unreadable response');
  }
  if (!res.ok) {
    const err = (json as ApiErrorBody | undefined)?.error;
    const ra = Number(res.headers.get('Retry-After'));
    throw new ApiError(
      res.status,
      err?.code ?? 'http_error',
      err?.message ?? res.statusText,
      err?.details,
      Number.isFinite(ra) ? ra : undefined,
    );
  }
  return json as T;
}

/** Upload with progress (XHR — fetch has no upload progress). */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

function upload<T>(
  url: string,
  form: FormData,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let json: unknown;
      try {
        json = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        json = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(json as T);
      else {
        const err = (json as ApiErrorBody | undefined)?.error;
        reject(new ApiError(xhr.status, err?.code ?? 'http_error', err?.message ?? 'Upload failed', err?.details));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Upload failed — you appear to be offline'));
    xhr.ontimeout = () => reject(new ApiError(0, 'timeout', 'The upload timed out'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

export const api = {
  listDocuments: () => request<DocumentSummary[]>('GET', '/api/documents'),
  createDocument: (markdown = '') => request<DocumentDto>('POST', '/api/documents', { markdown }),
  getDocument: (id: string) => request<DocumentDto>('GET', `/api/documents/${id}`),
  saveDocument: (id: string, markdown: string, baseRev: number, force = false, keepalive = false) =>
    request<DocumentDto>(
      'PUT',
      `/api/documents/${id}`,
      { markdown, baseRev, ...(force ? { force } : {}) },
      { keepalive },
    ),
  renameDocument: (id: string, title: string | null) =>
    request<DocumentDto>('PATCH', `/api/documents/${id}`, { title }),
  deleteDocument: (id: string) => request<void>('DELETE', `/api/documents/${id}`),
  undeleteDocument: (id: string) => request<DocumentDto>('POST', `/api/documents/${id}/undelete`),
  copyDocument: (id: string, versionId?: string) =>
    request<DocumentDto>('POST', `/api/documents/${id}/copy`, versionId ? { versionId } : {}),
  duplicateDocument: (id: string) => request<DocumentDto>('POST', `/api/documents/${id}/duplicate`),
  listBookmarks: () => request<BookmarksDto>('GET', '/api/bookmarks'),
  setBookmark: (id: string, groupId: string | null) =>
    request<BookmarksDto>('PUT', `/api/documents/${id}/bookmark`, { groupId }),
  removeBookmark: (id: string) => request<BookmarksDto>('DELETE', `/api/documents/${id}/bookmark`),
  createBookmarkGroup: (name: string) => request<BookmarkGroupDto>('POST', '/api/bookmark-groups', { name }),
  renameBookmarkGroup: (id: string, name: string) =>
    request<BookmarkGroupDto>('PATCH', `/api/bookmark-groups/${id}`, { name }),
  deleteBookmarkGroup: (id: string) => request<BookmarksDto>('DELETE', `/api/bookmark-groups/${id}`),
  importFiles: (files: File[]) => {
    const form = new FormData();
    for (const f of files)
      form.append('file', f, (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
    return upload<{ documents: DocumentDto[]; missing: string[] }>('/api/import', form);
  },

  uploadImage: (
    documentId: string,
    file: Blob,
    name: string,
    onProgress?: (f: number) => void,
    signal?: AbortSignal,
  ) => {
    const form = new FormData();
    form.append('file', file, name);
    return upload<ImageDto>(`/api/documents/${documentId}/images`, form, onProgress, signal);
  },
  getImage: (id: string) => request<ImageDto>('GET', `/api/images/${id}`),
  saveEdits: (id: string, edits: ImageEdits, baseRev: number, force = false) =>
    request<ImageDto>('PUT', `/api/images/${id}/edits`, { edits, baseRev, ...(force ? { force } : {}) }),
  /** Redaction-baked, uncropped preview of unsaved edits (annotator). */
  previewEdits: async (id: string, edits: ImageEdits, w?: number, signal?: AbortSignal): Promise<Blob> => {
    const res = await fetch(`/api/images/${id}/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ edits, ...(w ? { w: Math.round(w) } : {}) }),
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, 'preview_failed', 'Preview failed');
    return res.blob();
  },
  originalUrl: (id: string) => `/api/images/${id}/original`,
  cloneImage: (id: string, documentId: string) => request<ImageDto>('POST', `/api/images/${id}/clone`, { documentId }),

  listVersions: (documentId: string, named = false) =>
    request<VersionSummaryDto[]>('GET', `/api/documents/${documentId}/versions${named ? '?named=true' : ''}`),
  createVersion: (documentId: string, label: string, description?: string) =>
    request<VersionSummaryDto>('POST', `/api/documents/${documentId}/versions`, { label, description }),
  getVersion: (id: string) => request<VersionDto>('GET', `/api/versions/${id}`),
  labelVersion: (id: string, label: string | null, description?: string | null) =>
    request<VersionSummaryDto>('PATCH', `/api/versions/${id}`, { label, description }),
  restoreVersion: (id: string) => request<DocumentDto>('POST', `/api/versions/${id}/restore`),

  search: (q: string, signal?: AbortSignal) =>
    request<SearchResponseDto>('GET', `/api/search?q=${encodeURIComponent(q)}`, undefined, { signal }),
  /** Same-origin download URLs (the server sets Content-Disposition, so a plain link downloads). */
  exportUrl: (documentId: string, format: 'md' | 'zip') => `/api/documents/${documentId}/export?format=${format}`,
  exportAllUrl: () => '/api/export/all',
  requestExport: (documentId: string, pageSize: PageSize, rev?: number, pages?: string | null) =>
    request<ExportJobDto>('POST', `/api/documents/${documentId}/exports`, { pageSize, rev, pages: pages || undefined }),
  listExports: (documentId: string) => request<ExportJobDto[]>('GET', `/api/documents/${documentId}/exports`),
  getExport: (id: string) => request<ExportJobDto>('GET', `/api/exports/${id}`),
  retryExport: (id: string) => request<ExportJobDto>('POST', `/api/exports/${id}/retry`),
};
