import type { Mark, Node as PMNode } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, TextSelection, type Command } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';

/** Meta key of an otherwise empty transaction: dispatching it makes `decorations` re-run (mode switches). */
export const LIVE_MARKERS_REFRESH = 'truppermd-live-markers-refresh';
const MAX_BLOCKS = 200;

type Pair = (mark: Mark) => [open: string, close: string];
const INLINE: Record<string, Pair> = {
  strong: () => ['**', '**'],
  emphasis: () => ['*', '*'],
  inlineCode: () => ['`', '`'],
  strike_through: () => ['~~', '~~'],
  link: (m) => ['[', `](${String(m.attrs.href ?? '')})`],
};

/**
 * Home on the first visual line of a heading. The "## " marker widget sits before the text, and
 * Chromium parks the caret in front of it (where no document position exists), so the first Home press
 * is swallowed and a following Enter splits at the old position. Move to the text start ourselves;
 * other lines and blocks keep the native behaviour.
 */
export const homeInHeading =
  (extend: boolean): Command =>
  (state, dispatch, view) => {
    const { $head, $anchor, empty } = state.selection;
    if (!view || $head.parent.type.name !== 'heading' || (!extend && !empty) || !view.endOfTextblock('up'))
      return false;
    const start = $head.start();
    if (dispatch) {
      const sel = TextSelection.create(state.doc, extend ? $anchor.pos : start, start);
      dispatch(state.tr.setSelection(sel).scrollIntoView());
    }
    return true;
  };

function widget(text: string, pos: number, side: -1 | 1, kind: string): Decoration {
  return Decoration.widget(
    pos,
    () => {
      const el = document.createElement('span');
      el.className = `md-marker md-marker-${kind}`;
      el.textContent = text;
      el.setAttribute('aria-hidden', 'true');
      return el;
    },
    { side, key: `${kind}:${side}:${pos}:${text}`, marks: [] },
  );
}

function decorateBlock(block: PMNode, pos: number, quoteDepth: number, out: Decoration[]) {
  const start = pos + 1;
  if (block.type.name === 'heading')
    out.push(widget(`${'#'.repeat(Number(block.attrs.level) || 1)} `, start, -1, 'heading'));
  else if (quoteDepth > 0) out.push(widget('> '.repeat(quoteDepth), start, -1, 'quote'));

  // One run per mark: opens where a child gains it, closes where it is lost.
  const open = new Map<string, { mark: Mark; from: number }>();
  const close = (type: string, at: number) => {
    const run = open.get(type);
    if (!run) return;
    out.push(widget(INLINE[type]!(run.mark)[1], at, 1, type));
    open.delete(type);
  };
  let cursor = start;
  block.forEach((child, offset) => {
    const from = start + offset;
    const marks = new Map(child.marks.filter((m) => m.type.name in INLINE).map((m) => [m.type.name, m] as const));
    let closed = false;
    for (const [type, run] of [...open])
      if (!marks.get(type)?.eq(run.mark)) {
        close(type, from);
        closed = true;
      }
    // Closers sit on side 1; openers at the same position must follow them (`**b**[l](u)`, not
    // `**b[**l](u)`), and equal-side widgets keep insertion order.
    for (const [type, mark] of marks) {
      if (open.has(type)) continue;
      open.set(type, { mark, from });
      out.push(widget(INLINE[type]!(mark)[0], from, closed ? 1 : -1, type));
    }
    cursor = from + child.nodeSize;
  });
  for (const type of [...open.keys()]) close(type, cursor);
}

/**
 * Obsidian-style Live Preview: text blocks the selection touches show their markdown syntax
 * (`## `, `**`, `` ` ``, `[](url)`, `> `) as faint, non-editable widgets. Everything else stays
 * rendered. Pure decorations: the document, and so the saved markdown, is never touched.
 */
export function liveMarkers(isOn: () => boolean) {
  return new Plugin({
    key: new PluginKey('TRUPPERMD_LIVE_MARKERS'),
    props: {
      decorations(state) {
        if (!isOn()) return DecorationSet.empty;
        const { from, to } = state.selection;
        const decorations: Decoration[] = [];
        let blocks = 0;
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isTextblock) return true;
          if (node.type.name !== 'code_block' && ++blocks <= MAX_BLOCKS) {
            const $pos = state.doc.resolve(pos + 1);
            let quotes = 0;
            for (let d = 1; d <= $pos.depth; d++) if ($pos.node(d).type.name === 'blockquote') quotes++;
            decorateBlock(node, pos, quotes, decorations);
          }
          return false;
        });
        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}
