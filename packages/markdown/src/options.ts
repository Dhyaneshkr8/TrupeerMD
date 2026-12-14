import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkStringify, { type Options as StringifyOptions } from 'remark-stringify';
import { unified } from 'unified';

/**
 * The one markdown dialect of the product (CommonMark + GFM) and its canonical stringify style.
 * Both `index.ts` and `preserve.ts` import from here, so their fingerprints can never drift apart.
 * The processors are built once: constructing a unified pipeline per call is expensive.
 */
export const STRINGIFY_OPTIONS: StringifyOptions = {
  bullet: '-',
  bulletOther: '*',
  emphasis: '*',
  strong: '*',
  fence: '`',
  fences: true,
  rule: '-',
  listItemIndent: 'one',
  incrementListMarker: true,
  resourceLink: true,
};

const parser = unified().use(remarkParse).use(remarkGfm);
const stringifier = unified().use(remarkGfm).use(remarkStringify, STRINGIFY_OPTIONS);

export const parseMarkdown = (markdown: string): Root => parser.parse(markdown) as Root;
export const stringifyMarkdown = (tree: Root): string => stringifier.stringify(tree);
