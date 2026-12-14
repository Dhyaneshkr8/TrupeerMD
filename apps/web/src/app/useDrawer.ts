import { useEffect } from 'react';
import { useUi } from '../state/store.ts';

/** Same breakpoint as the responsive block in styles.css. */
export const NARROW_QUERY = '(max-width: 860px)';
export const isNarrow = () => window.matchMedia(NARROW_QUERY).matches;

/** Page regions that must not be reachable (Tab, screen reader, click) while the drawer is open. */
const BEHIND = '.app > :not(.sidebar):not(.sidebar-scrim):not(.skip-link)';

/**
 * Narrow-screen drawer behaviour: leaving the narrow layout closes the drawer, and while it is open
 * the rest of the page is `inert`, focus moves into the drawer and returns to where it was on close.
 */
export function useDrawer() {
  const open = useUi((s) => s.sidebarOpen);
  const setOpen = useUi((s) => s.setSidebarOpen);

  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => !mq.matches && setOpen(false);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [setOpen]);

  useEffect(() => {
    if (!open || !isNarrow()) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const behind = [...document.querySelectorAll<HTMLElement>(BEHIND)];
    behind.forEach((el) => el.setAttribute('inert', ''));
    document.querySelector<HTMLElement>('#sidebar [role="tab"][aria-selected="true"]')?.focus();
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'));
      // The opener (tab bar toggle) is remounted when a document is picked; fall back to the page.
      (opener?.isConnected ? opener : document.getElementById('main'))?.focus();
    };
  }, [open]);
}
