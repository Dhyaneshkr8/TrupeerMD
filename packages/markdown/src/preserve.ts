import type { Root, RootContent } from 'mdast';
import { parseMarkdown, stringifyMarkdown } from './options.ts';

/**
 * Source-preserving serialisation.
 *
 * A WYSIWYG editor re-serialises the whole document on every change, which silently
 * "normalises" blocks the user never touched (bullet markers, emphasis characters, table
 * padding, list numbering…). Typora still ships open bugs of exactly this kind.
 *
 * We align the editor's output with the last-saved source block by block (LCS over
 * canonical fingerprints) and emit the ORIGINAL bytes for every unchanged block. Only
 * edited/inserted blocks take the editor's serialisation. A parse-equality guard makes the
 * result provably equivalent to the editor output; if it ever isn't, we fall back to it.
 */

export interface Block {
  /** Canonical serialisation of the block alone — equality means "same content". */
  fingerprint: string;
  start: number;
  end: number;
}

function fingerprint(node: RootContent): string {
  return stringifyMarkdown({ type: 'root', children: [stripPositions(node)] } as Root);
}

function stripPositions<T>(node: T): T {
  if (Array.isArray(node)) return node.map(stripPositions) as T;
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'position') continue;
      out[k] = stripPositions(v);
    }
    return out as T;
  }
  return node;
}

export function topLevelBlocks(markdown: string): Block[] {
  const tree = parseMarkdown(markdown);
  const out: Block[] = [];
  for (const child of tree.children) {
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    out.push({ fingerprint: fingerprint(child), start, end });
  }
  return out;
}

/** Largest LCS table we are willing to allocate (cells). Beyond it only the common head/tail is matched. */
const MAX_LCS_CELLS = 4_000_000;

/**
 * Longest common subsequence over fingerprints → matched index pairs (ascending).
 * The common prefix/suffix (the usual case: an edit is local) is matched directly, so the quadratic
 * table only covers the changed middle, and is skipped (those blocks come from `next`, which the
 * parse-equality guard keeps correct) when it would exceed MAX_LCS_CELLS.
 */
function lcs(a: Block[], b: Block[]): [number, number][] {
  const n = a.length;
  const m = b.length;
  let head = 0;
  while (head < n && head < m && a[head]!.fingerprint === b[head]!.fingerprint) head++;
  let tail = 0;
  while (tail < n - head && tail < m - head && a[n - 1 - tail]!.fingerprint === b[m - 1 - tail]!.fingerprint) tail++;

  const pairs: [number, number][] = [];
  for (let k = 0; k < head; k++) pairs.push([k, k]);

  const rows = n - head - tail;
  const cols = m - head - tail;
  if (rows > 0 && cols > 0 && (rows + 1) * (cols + 1) <= MAX_LCS_CELLS) {
    // Intern fingerprints to small ints so the inner loop compares numbers, not strings.
    const ids = new Map<string, number>();
    const intern = (blocks: Block[], from: number, count: number) =>
      Uint32Array.from({ length: count }, (_, k) => {
        const f = blocks[from + k]!.fingerprint;
        let id = ids.get(f);
        if (id === undefined) ids.set(f, (id = ids.size));
        return id;
      });
    const x = intern(a, head, rows);
    const y = intern(b, head, cols);
    const w = cols + 1;
    const dp = new Uint32Array((rows + 1) * w);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        dp[i * w + j] = x[i] === y[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (x[i] === y[j]) {
        pairs.push([head + i, head + j]);
        i++;
        j++;
      } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
      else j++;
    }
  }

  for (let k = tail; k > 0; k--) pairs.push([n - k, m - k]);
  return pairs;
}

const canonical = (md: string) => stringifyMarkdown(stripPositions(parseMarkdown(md)));

/**
 * @param original  the markdown as last saved (source of truth bytes)
 * @param next      the editor's fresh serialisation of the current document
 * @returns markdown equivalent to `next`, reusing `original` bytes for unchanged blocks
 */
export function preserveSerialize(original: string, next: string): string {
  if (original === next) return original;
  let origBlocks: Block[];
  let nextBlocks: Block[];
  try {
    origBlocks = topLevelBlocks(original);
    nextBlocks = topLevelBlocks(next);
  } catch {
    return next;
  }
  if (!origBlocks.length || !nextBlocks.length) return next;

  const pairs = lcs(origBlocks, nextBlocks);
  const matchOf = new Map<number, number>(pairs.map(([o, n]) => [n, o]));

  let out = '';
  let prevOrig: number | null = null;
  for (let j = 0; j < nextBlocks.length; j++) {
    const nb = nextBlocks[j]!;
    const o = matchOf.get(j);
    if (j === 0) {
      // Leading text before the first block (e.g. BOM-less blank lines) is kept when the first block is unchanged.
      out += o === 0 ? original.slice(0, origBlocks[0]!.start) : '';
    } else {
      const prevNext = nextBlocks[j - 1]!;
      if (o !== undefined && prevOrig !== null && o === prevOrig + 1) {
        out += original.slice(origBlocks[prevOrig]!.end, origBlocks[o]!.start);
      } else {
        out += next.slice(prevNext.end, nb.start) || '\n\n';
      }
    }
    out += o !== undefined ? original.slice(origBlocks[o]!.start, origBlocks[o]!.end) : next.slice(nb.start, nb.end);
    prevOrig = o ?? null;
  }
  const lastOrig = origBlocks.length - 1;
  out += prevOrig === lastOrig ? original.slice(origBlocks[lastOrig]!.end) : next.slice(nextBlocks.at(-1)!.end) || '\n';

  try {
    if (canonical(out) !== canonical(next)) return next;
  } catch {
    return next;
  }
  return out;
}
