/**
 * Accessibility fixes for DOM that Milkdown/Crepe generates (we cannot change its templates):
 *  - the table "+" buttons have no text → name them;
 *  - code-block editors (CodeMirror) are unnamed textboxes → label them;
 *  - list items are wrapped in `<div class="milkdown-list-item-block">` inside `<ul>/<ol>`, which
 *    breaks list semantics → expose the wrapper as the list item and let the inner <li> step aside (role="none").
 * A MutationObserver re-applies them as ProseMirror re-renders; work per mutation is O(added nodes).
 */
const LABELS: Record<string, string> = { 'x-line-drag-handle': 'Add row', 'y-line-drag-handle': 'Add column' };

const ADD_BUTTON = '.line-handle .add-button:not([aria-label])';
const CODE = '.cm-content:not([aria-label])';
const ITEM = ':is(ul, ol) > .milkdown-list-item-block:not([role])';
const ALL = `${ADD_BUTTON}, ${CODE}, ${ITEM}`;

function fix(el: HTMLElement) {
  if (el.matches(ADD_BUTTON)) {
    const role = el.closest<HTMLElement>('[data-role]')?.dataset.role ?? '';
    el.setAttribute('aria-label', LABELS[role] ?? 'Add');
  } else if (el.matches(CODE)) {
    el.setAttribute('aria-label', 'Code block');
  } else if (el.matches(ITEM)) {
    el.setAttribute('role', 'listitem');
    el.querySelector(':scope > li')?.setAttribute('role', 'none');
  } else if (el.localName === 'li' && el.parentElement?.matches('.milkdown-list-item-block[role="listitem"]')) {
    // The <li> arrived after its wrapper was already fixed.
    el.setAttribute('role', 'none');
  }
}

/** Fix `el` and its descendants: cost is proportional to that subtree, never to the document. */
function patch(el: HTMLElement) {
  fix(el);
  for (const d of el.querySelectorAll<HTMLElement>(ALL)) fix(d);
}

export function keepSemantics(editorDom: HTMLElement): () => void {
  patch(editorDom);
  const mo = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement) patch(n);
  });
  mo.observe(editorDom, { childList: true, subtree: true });
  return () => mo.disconnect();
}
