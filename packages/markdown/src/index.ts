import type { Definition, Heading, Image, ImageReference } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { parseMarkdown, stringifyMarkdown } from './options.ts';

export { parseMarkdown, stringifyMarkdown, STRINGIFY_OPTIONS } from './options.ts';
export { preserveSerialize, topLevelBlocks, type Block } from './preserve.ts';

/**
 * Single markdown dialect for the whole product: CommonMark + GFM (tables, task lists,
 * strikethrough, autolinks) parsed by remark. The editor (Milkdown) is built on the same
 * remark stack, so what you see while editing is what the PDF renderer parses.
 */

/** Canonical form of a markdown string (parse → stringify). Used for equality checks. */
export function normalizeMarkdown(markdown: string): string {
  return stringifyMarkdown(parseMarkdown(markdown));
}

/** Title = first H1, else first non-empty text line, else "Untitled". */
export function extractTitle(markdown: string): string {
  const tree = parseMarkdown(markdown);
  let title: string | null = null;
  visit(tree, 'heading', (node: Heading) => {
    if (title === null && node.depth === 1) {
      title = toString(node).trim();
      return false;
    }
    return undefined;
  });
  if (title) return clip(title);
  for (const child of tree.children) {
    const t = toString(child).trim();
    if (t) return clip(t);
  }
  return 'Untitled';
}

function clip(s: string): string {
  const one = s.replace(/\s+/g, ' ');
  return one.length > 120 ? `${one.slice(0, 117)}…` : one;
}

export interface ImageRef {
  url: string;
  alt: string;
  start: number;
  end: number;
}

/** All image nodes with their source offsets. */
export function findImages(markdown: string): ImageRef[] {
  const out: ImageRef[] = [];
  visit(parseMarkdown(markdown), 'image', (node: Image) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    out.push({ url: node.url, alt: node.alt ?? '', start, end });
  });
  return out;
}

/** Where a destination may start inside an inline image `![alt](` or a definition `[ref]:`. */
const INLINE_DEST_PREFIX = /\]\(\s*<?$/;
const DEFINITION_DEST_PREFIX = /\]:\s*<?$/;

/**
 * Splice `next` over the URL occurrence in `src` that is the real destination: the one right after
 * `](` / `]:`. A plain `lastIndexOf` would hit a title or alt text that repeats the URL.
 */
function spliceDestination(src: string, url: string, next: string, prefix: RegExp): string | null {
  for (let at = src.indexOf(url); at !== -1; at = src.indexOf(url, at + 1)) {
    if (prefix.test(src.slice(0, at))) return src.slice(0, at) + next + src.slice(at + url.length);
  }
  return null; // encoded/escaped URL: leave untouched
}

/**
 * Rewrite image URLs while preserving every other byte of the source (offset-based splice,
 * not re-serialisation) — used by import so the stored markdown stays faithful to the file.
 * Handles inline images and reference-style images (`![a][ref]` + `[ref]: url`), where the
 * definition is rewritten as long as nothing but images refers to it.
 */
export function rewriteImageUrls(markdown: string, map: (url: string) => string | null): string {
  const tree = parseMarkdown(markdown);
  const imageRefIds = new Set<string>();
  const otherRefIds = new Set<string>();
  const targets: { url: string; start: number; end: number; prefix: RegExp }[] = [];
  const span = (n: Image | Definition) => {
    const start = n.position?.start.offset;
    const end = n.position?.end.offset;
    return start === undefined || end === undefined ? null : { start, end };
  };
  visit(tree, (node) => {
    if (node.type === 'image') {
      const r = span(node as Image);
      if (r) targets.push({ url: (node as Image).url, ...r, prefix: INLINE_DEST_PREFIX });
    } else if (node.type === 'imageReference') imageRefIds.add((node as ImageReference).identifier);
    else if (node.type === 'linkReference') otherRefIds.add((node as { identifier: string }).identifier);
  });
  visit(tree, 'definition', (node: Definition) => {
    const r = span(node);
    if (r && imageRefIds.has(node.identifier) && !otherRefIds.has(node.identifier)) {
      targets.push({ url: node.url, ...r, prefix: DEFINITION_DEST_PREFIX });
    }
  });

  let out = markdown;
  for (const t of targets.sort((a, b) => b.start - a.start)) {
    const next = map(t.url);
    if (next === null || next === t.url) continue;
    const spliced = spliceDestination(out.slice(t.start, t.end), t.url, next, t.prefix);
    if (spliced !== null) out = out.slice(0, t.start) + spliced + out.slice(t.end);
  }
  return out;
}

export { toString as mdastToString };
