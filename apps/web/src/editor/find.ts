import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import type { Node as PMNode } from '@milkdown/kit/prose/model';

/** In-document find: highlights every match, one is "active". Works in Live Preview and Reading view. */
export interface FindMatch {
  from: number;
  to: number;
}

export interface FindSummary {
  query: string;
  count: number;
  /** 0-based index of the active match, -1 when there are none. */
  index: number;
}

interface FindState {
  query: string;
  matches: FindMatch[];
  active: number;
  deco: DecorationSet;
}

const MAX_MATCHES = 2000;
const key = new PluginKey<FindState>('TRUPPERMD_FIND');
type Meta = { query?: string; active?: number };

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches are found per textblock over its concatenated text, so a phrase still matches across
 * bold/italic/link boundaries. Non-text inline nodes (images, hard breaks) become U+FFFC.
 */
function findMatches(doc: PMNode, query: string): FindMatch[] {
  if (!query) return [];
  const re = new RegExp(escapeRegExp(query), 'giu');
  const out: FindMatch[] = [];
  doc.descendants((node, pos) => {
    if (out.length >= MAX_MATCHES) return false;
    if (!node.isTextblock) return true;
    let text = '';
    const at: number[] = []; // string index -> document position
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const t = child.text!;
        for (let i = 0; i < t.length; i++) at.push(start + i);
        text += t;
      } else {
        at.push(start);
        text += '￼';
      }
    });
    for (const m of text.matchAll(re)) {
      if (!m[0]) continue;
      out.push({ from: at[m.index!]!, to: at[m.index! + m[0].length - 1]! + 1 });
      if (out.length >= MAX_MATCHES) break;
    }
    return false;
  });
  return out;
}

function build(
  doc: PMNode,
  query: string,
  active: number,
): { matches: FindMatch[]; active: number; deco: DecorationSet } {
  const matches = findMatches(doc, query);
  const a = matches.length ? Math.max(0, Math.min(active, matches.length - 1)) : -1;
  const deco = DecorationSet.create(
    doc,
    matches.map((m, i) =>
      Decoration.inline(m.from, m.to, { class: i === a ? 'ink-find ink-find-active' : 'ink-find' }),
    ),
  );
  return { matches, active: a, deco };
}

export function findPlugin(onChange: (s: FindSummary) => void): Plugin<FindState> {
  return new Plugin<FindState>({
    key,
    state: {
      init: () => ({ query: '', matches: [], active: -1, deco: DecorationSet.empty }),
      apply(tr, prev) {
        const meta = tr.getMeta(key) as Meta | undefined;
        if (!meta && !tr.docChanged) return prev;
        const query = meta?.query ?? prev.query;
        const wanted = meta?.active ?? (meta?.query !== undefined ? 0 : prev.active);
        return { query, ...build(tr.doc, query, wanted) };
      },
    },
    props: { decorations: (state) => key.getState(state)?.deco ?? null },
    view: () => {
      let last = '';
      return {
        update(view) {
          const s = key.getState(view.state)!;
          const sig = `${s.query}|${s.matches.length}|${s.active}`;
          if (sig === last) return;
          last = sig;
          onChange({ query: s.query, count: s.matches.length, index: s.active });
        },
      };
    },
  });
}

export interface FindController {
  set(query: string): void;
  next(): void;
  prev(): void;
  clear(): void;
  /** Put the caret on the active match (like closing a browser find bar). */
  selectActive(): void;
  subscribe(cb: (s: FindSummary) => void): () => void;
}

export function createFindController(
  getView: () => EditorView | null,
  listeners: Set<(s: FindSummary) => void>,
): FindController {
  const dispatch = (meta: Meta) => {
    const view = getView();
    if (!view) return;
    view.dispatch(view.state.tr.setMeta(key, meta).setMeta('addToHistory', false));
    scrollToActive(view);
  };
  const step = (dir: 1 | -1) => {
    const view = getView();
    const s = view && key.getState(view.state);
    if (!s || !s.matches.length) return;
    dispatch({ active: (s.active + dir + s.matches.length) % s.matches.length });
  };
  return {
    set: (query) => dispatch({ query }),
    next: () => step(1),
    prev: () => step(-1),
    clear: () => dispatch({ query: '' }),
    selectActive: () => {
      const view = getView();
      const s = view && key.getState(view.state);
      const m = s && s.matches[s.active];
      if (!view || !m) return;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)).scrollIntoView());
      view.focus();
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function scrollToActive(view: EditorView) {
  const el = view.dom.querySelector('.ink-find-active');
  el?.scrollIntoView({ block: 'center', inline: 'nearest' });
}
