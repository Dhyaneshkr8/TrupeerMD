import { QueryClient } from '@tanstack/react-query';
import type { ImageDto } from '@truppermd/shared';
import { ApiError } from './client.ts';

/**
 * Singleton so ProseMirror node views (separate React roots) share the same cache as the app.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => (e instanceof ApiError ? e.isRetryable && n < 3 : n < 2),
    },
  },
});

export const keys = {
  documents: ['documents'] as const,
  bookmarks: ['bookmarks'] as const,
  document: (id: string) => ['document', id] as const,
  image: (id: string) => ['image', id] as const,
  versions: (docId: string) => ['versions', docId] as const,
  version: (id: string) => ['version', id] as const,
  exports: (docId: string) => ['exports', docId] as const,
};

/** Push a fresh ImageDto into the cache (all image blocks showing it re-render). */
export function setImage(img: ImageDto) {
  queryClient.setQueryData(keys.image(img.id), img);
}
