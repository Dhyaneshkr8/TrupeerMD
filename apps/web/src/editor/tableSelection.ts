import { Plugin } from '@milkdown/kit/prose/state';
import { CellSelection, TableMap } from '@milkdown/kit/prose/tables';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';

/**
 * Marks the outer edges of a table selection (`sel-top/-bottom/-left/-right` on its cells) so CSS can
 * draw ONE rounded outline around a selected row, column or block of cells (as Obsidian does)
 * instead of boxing every cell separately.
 */
export const tableSelectionEdges = $prose(
  () =>
    new Plugin({
      props: {
        decorations(state) {
          const sel = state.selection;
          if (!(sel instanceof CellSelection)) return null;
          const table = sel.$anchorCell.node(-1);
          const start = sel.$anchorCell.start(-1);
          const map = TableMap.get(table);
          const rect = map.rectBetween(sel.$anchorCell.pos - start, sel.$headCell.pos - start);
          const decos: Decoration[] = [];
          for (const offset of map.cellsInRect(rect)) {
            const cell = table.nodeAt(offset);
            if (!cell) continue;
            const at = map.findCell(offset);
            const cls: string[] = [];
            if (at.top === rect.top) cls.push('sel-top');
            if (at.bottom === rect.bottom) cls.push('sel-bottom');
            if (at.left === rect.left) cls.push('sel-left');
            if (at.right === rect.right) cls.push('sel-right');
            if (cls.length)
              decos.push(Decoration.node(start + offset, start + offset + cell.nodeSize, { class: cls.join(' ') }));
          }
          return DecorationSet.create(state.doc, decos);
        },
      },
    }),
);
