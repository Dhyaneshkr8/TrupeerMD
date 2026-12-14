/**
 * Post-processing of the markdown Milkdown emits, before the source-preserving serializer runs.
 * Pure string functions (unit-tested). Every rewrite skips fenced code blocks: code is content,
 * so a `<br />` line or a `| - |` row inside a fence must be saved exactly as typed.
 */

/** A paragraph that holds only `<br />` (optionally as an empty list/task item) exists in the original. */
const EMPTY_BR_IN_ORIGINAL = /(^|\n)\s*(?:(?:[-*+]|\d+[.)])(?: \[[ xX]\])? )?<br \/>(\n|$)/;
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TOKEN = /\u0000(\d+)\u0000/g;

/** Replace each fenced block with a one-line placeholder; `unmask` puts them back. */
function mask(md: string): { text: string; unmask: (s: string) => string } {
  if (!md.includes('```') && !md.includes('~~~')) return { text: md, unmask: (s) => s };
  if (md.includes('\u0000')) return { text: md, unmask: (s) => s }; // cannot mask safely; rare enough to leave as is
  const lines = md.split('\n');
  const out: string[] = [];
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN_FENCE.exec(lines[i]!);
    if (!open) {
      out.push(lines[i]!);
      continue;
    }
    const fence = open[1]!;
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    let end = i + 1;
    while (end < lines.length && !close.test(lines[end]!)) end++;
    const last = Math.min(end, lines.length - 1); // an unclosed fence runs to the end
    out.push(`\u0000${blocks.length}\u0000`);
    blocks.push(lines.slice(i, last + 1).join('\n'));
    i = last;
  }
  return { text: out.join('\n'), unmask: (s) => s.replace(TOKEN, (_, n: string) => blocks[Number(n)] ?? '') };
}

/**
 * - Empty paragraphs (an extra Enter) come out as `<br />` blocks: drop them unless the original
 *   document already contained such a line (then it is the user's own content).
 * - Unpadded GFM tables get a 1-dash delimiter row (`| - |`): write the conventional `---`.
 */
export function cleanEmittedMarkdown(md: string, original: string): string {
  const hasBr = md.includes('<br />') && !EMPTY_BR_IN_ORIGINAL.test(original);
  const hasTable = md.includes('| -');
  if (!hasBr && !hasTable) return md;
  const { text, unmask } = mask(md);
  let out = text;
  if (hasBr) {
    out = out
      .replace(/^<br \/>\n+/, '')
      .replace(/\n\n<br \/>(?=\n\n|\n?$)/g, '')
      .replace(/^(\s*(?:[-*+]|\d+[.)])(?: \[[ xX]\])?) <br \/>$/gm, '$1');
  }
  if (hasTable) {
    out = out.replace(/^\|(?:[ \t]*:?-:?[ \t]*\|)+[ \t]*$/gm, (row) => row.replace(/(?<=[|:\s])-(?=[\s:|])/g, '---'));
  }
  return unmask(out);
}
