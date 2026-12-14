/**
 * Opening links from the editor. Link targets are untrusted document content, so only web / mail /
 * phone links are ever opened, bare domains get https://, and `javascript:`, `data:`, relative and
 * app-internal targets are refused.
 */
const SAFE_SCHEME = /^(https?|mailto|tel):/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const BARE_DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i;

export function openableUrl(raw: string | null | undefined): string | null {
  const href = (raw ?? '').trim();
  if (!href || /[\u0000-\u001f\s]/.test(href)) return null;
  if (SAFE_SCHEME.test(href)) return href;
  if (ANY_SCHEME.test(href) && !/^[a-z0-9.-]+:\d+/i.test(href)) return null; // javascript:, data:, file:, …
  if (BARE_DOMAIN.test(href)) return `https://${href}`;
  return null;
}

function openLink(raw: string | null | undefined): boolean {
  const url = openableUrl(raw);
  if (!url) return false;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Cmd/Ctrl+click on a link in the editor opens it (like Obsidian / VS Code); in Reading view a plain
 * click opens it. Clicking the URL in the link preview tooltip opens it too. Returns a cleanup.
 */
export function attachLinkOpening(root: HTMLElement, isEditable: () => boolean): () => void {
  const hasMod = (e: MouseEvent | KeyboardEvent) => e.metaKey || e.ctrlKey;

  const onClick = (e: MouseEvent) => {
    const target = e.target as Element | null;
    const anchor = target?.closest?.('a[href]');
    if (anchor && root.contains(anchor)) {
      if (!hasMod(e) && isEditable()) return; // plain click in the editor = place the caret
      e.preventDefault();
      e.stopPropagation();
      openLink(anchor.getAttribute('href'));
      return;
    }
    const display = target?.closest?.('.milkdown-link-preview .link-display');
    if (display) {
      e.preventDefault();
      openLink(display.textContent);
    }
  };
  // Keep the caret where it is when Cmd/Ctrl+click opens a link.
  const onMouseDown = (e: MouseEvent) => {
    if (hasMod(e) && (e.target as Element | null)?.closest?.('a[href]') && root.contains(e.target as Node))
      e.preventDefault();
  };
  const setMod = (e: KeyboardEvent) => {
    root.dataset.mod = hasMod(e) ? 'true' : 'false';
  };
  const clearMod = () => {
    root.dataset.mod = 'false';
  };

  document.addEventListener('click', onClick, true);
  root.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('keydown', setMod);
  window.addEventListener('keyup', setMod);
  window.addEventListener('blur', clearMod);
  return () => {
    document.removeEventListener('click', onClick, true);
    root.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('keydown', setMod);
    window.removeEventListener('keyup', setMod);
    window.removeEventListener('blur', clearMod);
  };
}
