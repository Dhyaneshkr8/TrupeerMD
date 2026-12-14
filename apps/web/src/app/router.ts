import { useSyncExternalStore } from 'react';

/** Minimal path router: "/" and "/d/:id". */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
window.addEventListener('popstate', notify);

export function navigate(path: string, replace = false) {
  if (location.pathname === path) return;
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  notify();
}

export function useDocumentId(): string | null {
  const path = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => location.pathname,
  );
  const m = /^\/d\/([0-9a-f-]{36})\/?$/.exec(path);
  return m ? m[1]! : null;
}
