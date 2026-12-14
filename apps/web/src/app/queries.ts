import { keys, queryClient } from '../api/queryClient.ts';

/** Shared cache refreshes for the sidebar, so each panel doesn't re-declare them. */
export const refreshDocuments = () => queryClient.invalidateQueries({ queryKey: keys.documents });
export const refreshBookmarks = () => queryClient.invalidateQueries({ queryKey: keys.bookmarks });
export const refreshDocumentsAndBookmarks = () => Promise.all([refreshDocuments(), refreshBookmarks()]);
