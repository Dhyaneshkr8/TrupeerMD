import type { Ctx } from '@milkdown/kit/ctx';
import type { Break } from 'mdast';
import { defaultHandlers, type Handle } from 'mdast-util-to-markdown';
import { $remark } from '@milkdown/kit/utils';
import { addRowWithAlignment } from '@milkdown/kit/preset/gfm';
import { isInTable, selectedRect } from '@milkdown/kit/prose/tables';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';

/**
 * Obsidian-style table keys.
 *  - Enter: move to the cell below; on the last row add a new row (same column) and go there.
 *  - Shift+Enter: line break inside the cell (a `<br>`), never a new row.
 *  - Mod+Enter keeps its old meaning (leave the table, add a paragraph after it).
 */
export function handleTableKey(ctx: Ctx, view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
  if (!view.editable || !isInTable(view.state)) return false;

  if (event.shiftKey) {
    const br = view.state.schema.nodes.hardbreak;
    if (!br) return false;
    view.dispatch(view.state.tr.replaceSelectionWith(br.create()).scrollIntoView());
    return true;
  }

  let rect = selectedRect(view.state);
  if (rect.bottom >= rect.map.height) {
    view.dispatch(addRowWithAlignment(ctx, view.state.tr, rect, rect.bottom));
    rect = selectedRect(view.state);
  }
  const { map, tableStart, left, bottom } = rect;
  if (bottom >= map.height) return true;
  const cellPos = tableStart + map.map[bottom * map.width + left]!;
  const cell = view.state.doc.nodeAt(cellPos);
  if (!cell) return true;
  // Caret at the end of the target cell's text, ready to type or extend.
  const $end = view.state.doc.resolve(cellPos + cell.nodeSize - 1);
  view.dispatch(view.state.tr.setSelection(TextSelection.near($end, -1)).scrollIntoView());
  return true;
}

// ---- `<br>` in table cells ---------------------------------------------------------------
// GFM has no multi-line cells, so a line break inside a cell is written as `<br />` (what
// Obsidian does) and read back as a real hard break instead of a literal "<br>" chip.

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}
const BR = /^<br\s*\/?>$/i;

function brToBreak(node: MdNode) {
  if (!node.children) return;
  if (node.type === 'tableCell' && node.children.length > 1) {
    node.children = node.children.map((c) =>
      c.type === 'html' && c.value && BR.test(c.value.trim()) ? { type: 'break' } : c,
    );
  }
  for (const c of node.children) brToBreak(c);
}

export const tableCellBreaks = $remark('ink-table-cell-breaks', () => () => (tree) => brToBreak(tree as MdNode));

/** `remark-stringify` handler: a break inside a table cell is `<br />`, elsewhere the stock one. */
export const breakHandler: Handle = (node, parent, state, info) =>
  parent?.type === 'tableCell' ? '<br />' : defaultHandlers.break(node as Break, parent, state, info);
