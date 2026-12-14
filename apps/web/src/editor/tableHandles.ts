/**
 * Milkdown only keeps the table's "+" (add row / add column) alive while the pointer is within 8 px
 * of a cell border; one pixel too far and the button fades and forgets which row it was for, so a
 * click on it does nothing. Reaching a button at the table edge means travelling ~100 px, and a
 * hand never stays inside a 16 px band that long.
 *
 * While a line handle is shown, pointer moves inside its tolerance zone are kept away from Milkdown
 * (capture phase), so the handle stays put until the pointer clearly goes elsewhere.
 */
const REACH = 16; // px around the line / button that still counts as "heading for the +"

function zoneOf(handle: HTMLElement): DOMRect {
  const r = handle.getBoundingClientRect();
  const btn = handle.querySelector('.add-button')?.getBoundingClientRect();
  const left = Math.min(r.left, btn?.left ?? r.left);
  const right = Math.max(r.right, btn?.right ?? r.right);
  const top = Math.min(r.top, btn?.top ?? r.top);
  const bottom = Math.max(r.bottom, btn?.bottom ?? r.bottom);
  return new DOMRect(left - REACH, top - REACH, right - left + 2 * REACH, bottom - top + 2 * REACH);
}

export function keepLineHandlesAlive(root: HTMLElement): () => void {
  const onMove = (e: PointerEvent) => {
    const shown = root.querySelectorAll<HTMLElement>('.milkdown-table-block .line-handle[data-show="true"]');
    for (const handle of shown) {
      const z = zoneOf(handle);
      if (e.clientX >= z.left && e.clientX <= z.right && e.clientY >= z.top && e.clientY <= z.bottom) {
        e.stopPropagation();
        return;
      }
    }
  };
  root.addEventListener('pointermove', onMove, true);
  return () => root.removeEventListener('pointermove', onMove, true);
}
