import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  extractTitle,
  findImages,
  normalizeMarkdown,
  parseMarkdown,
  preserveSerialize,
  rewriteImageUrls,
  topLevelBlocks,
} from '@truppermd/markdown';
import { SAMPLE_NAMES, sampleMarkdown } from '../helpers.ts';

const TRAPS = fs.readFileSync(path.join(import.meta.dirname, '../fixtures/traps.md'), 'utf8');
const canonical = (md: string) => normalizeMarkdown(md);

/** Range in `a` that differs from `b` (common prefix/suffix stripped). */
function diffRange(a: string, b: string) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { start: p, endA: a.length - s, endB: b.length - s };
}

/** Replace the text of top-level block `k` of `md` with `replacement`. */
function replaceBlock(md: string, k: number, fn: (src: string) => string) {
  const b = topLevelBlocks(md)[k]!;
  return md.slice(0, b.start) + fn(md.slice(b.start, b.end)) + md.slice(b.end);
}

const docs: [string, string][] = [...SAMPLE_NAMES.map((n) => [n, sampleMarkdown(n)] as [string, string]), ['traps', TRAPS]];

describe('Gate A: source-preserving serialisation', () => {
  test.each(docs)('%s: preserve(original, normalize(original)) is byte-identical', (_n, original) => {
    const next = normalizeMarkdown(original);
    expect(preserveSerialize(original, next)).toBe(original);
  });

  test.each(docs)('%s: normalize is a fixed point after one pass (stable dialect)', (_n, original) => {
    const once = normalizeMarkdown(original);
    expect(normalizeMarkdown(once)).toBe(once);
  });

  test.each(docs)('%s: editing one paragraph changes only that paragraph', (_n, original) => {
    const next = normalizeMarkdown(original);
    const nextTree = parseMarkdown(next);
    const k = nextTree.children.findIndex((c, i) => c.type === 'paragraph' && i > 0 && i < nextTree.children.length - 1);
    expect(k).toBeGreaterThan(0);
    const edited = replaceBlock(next, k, (s) => `${s} EDITED-MARKER`);
    const out = preserveSerialize(original, edited);
    expect(canonical(out)).toBe(canonical(edited));
    expect(out).toContain('EDITED-MARKER');
    // The change must be confined to the window between the neighbouring blocks in the original.
    const ob = topLevelBlocks(original);
    expect(ob.length).toBe(nextTree.children.length);
    const d = diffRange(original, out);
    expect(d.start).toBeGreaterThanOrEqual(ob[k - 1]!.end);
    expect(d.endA).toBeLessThanOrEqual(ob[k + 1]!.start);
    // Every other block is byte-identical.
    for (let i = 0; i < ob.length; i++) {
      if (i === k) continue;
      expect(out).toContain(original.slice(ob[i]!.start, ob[i]!.end));
    }
  });

  test.each(docs)('%s: inserting a block keeps all original blocks byte-identical', (_n, original) => {
    const next = normalizeMarkdown(original);
    const nb = topLevelBlocks(next);
    const at = nb[Math.floor(nb.length / 2)]!;
    const edited = `${next.slice(0, at.start)}A brand new inserted paragraph.\n\n${next.slice(at.start)}`;
    const out = preserveSerialize(original, edited);
    expect(canonical(out)).toBe(canonical(edited));
    const ob = topLevelBlocks(original);
    for (const b of ob) expect(out).toContain(original.slice(b.start, b.end));
    expect(topLevelBlocks(out).length).toBe(ob.length + 1);
    // Only an insertion: removing the new paragraph gives back the original (modulo separators).
    expect(out.replace('A brand new inserted paragraph.\n\n', '')).toBe(original);
  });

  test.each(docs)('%s: deleting a block removes exactly that block', (_n, original) => {
    const next = normalizeMarkdown(original);
    const nb = topLevelBlocks(next);
    const k = Math.floor(nb.length / 2);
    const edited = next.slice(0, nb[k]!.start) + next.slice(nb[k + 1]!.start);
    const out = preserveSerialize(original, edited);
    expect(canonical(out)).toBe(canonical(edited));
    const ob = topLevelBlocks(original);
    expect(topLevelBlocks(out).length).toBe(ob.length - 1);
    for (let i = 0; i < ob.length; i++) {
      if (i === k) continue;
      expect(out).toContain(original.slice(ob[i]!.start, ob[i]!.end));
    }
  });

  test.each(docs)('%s: reordering blocks is still parse-equivalent to the editor output', (_n, original) => {
    const next = normalizeMarkdown(original);
    const nb = topLevelBlocks(next);
    const texts = nb.map((b) => next.slice(b.start, b.end));
    [texts[1], texts[2]] = [texts[2]!, texts[1]!];
    const edited = texts.join('\n\n') + '\n';
    const out = preserveSerialize(original, edited);
    expect(canonical(out)).toBe(canonical(edited));
  });

  test('replacing the whole document yields the editor output', () => {
    expect(preserveSerialize(TRAPS, '# Totally new\n')).toBe('# Totally new\n');
  });

  test('empty documents', () => {
    expect(preserveSerialize('', '')).toBe('');
    expect(preserveSerialize('', 'Hello\n')).toBe('Hello\n');
    expect(canonical(preserveSerialize('Hello\n', ''))).toBe('');
  });

  test('trap blocks survive untouched while a neighbour is edited', () => {
    const next = normalizeMarkdown(TRAPS);
    const tree = parseMarkdown(next);
    const k = tree.children.findIndex((c) => c.type === 'paragraph' && 'children' in c && JSON.stringify(c).includes('Escaped chars'));
    expect(k).toBeGreaterThan(0);
    const edited = replaceBlock(next, k, () => 'Escaped chars were rewritten.');
    const out = preserveSerialize(TRAPS, edited);
    expect(canonical(out)).toBe(canonical(edited));
    for (const s of [
      'Setext Heading One\n==================',
      '* star bullet one\n* star bullet two\n    * nested four-space star',
      'Paragraph with trailing whitespace   \nhard break',
      '__strong underscores__ and _em underscores_',
      '[ref]: https://example.com/ref "Ref Title"',
      '<div class="raw">\n  <b>raw html</b> block\n</div>',
      'func main() {\n\tif x {\n\t\tfmt.Println("tabs")',
      '~~~\ntilde fence\n~~~',
      '    indented code block',
      '| `a \\| b` | pipe in code |',
      '|unpadded|cell|',
      '   ```bash\n   echo "code under ordered item"\n   ```',
      '3) paren delimited',
      '***\n\n___',
    ]) {
      expect(out).toContain(s);
    }
  });

  test.each([
    ['tabs in code', '```\n\tindented\n\t\tmore\n```\n\nPara.\n'],
    ['star bullets', '* a\n* b\n\nPara.\n'],
    ['setext', 'Title\n=====\n\nSub\n---\n\nPara.\n'],
    ['reference links', 'See [x][1].\n\n[1]: http://e.com\n\nPara.\n'],
    ['html', '<details><summary>s</summary>\n\nbody\n\n</details>\n\nPara.\n'],
    ['trailing whitespace', 'line one  \nline two\n\nPara.   \n'],
    ['escapes', '\\* \\_ \\` \\# \\> \\| \\\\\n\nPara.\n'],
    ['table code pipes', '| a | b |\n|---|---|\n| `x \\| y` | `<workspace>` |\n\nPara.\n'],
    ['ordered + nested', '1. one\n   - a\n     - [ ] t\n2. two\n\n   ```sh\n   ls\n   ```\n\nPara.\n'],
    ['task lists', '- [ ] a\n- [x] b\n  - [ ] c\n\nPara.\n'],
    ['thematic after para (setext risk)', 'Para\n\n---\n\nTail.\n'],
    ['crlf', 'Line\r\n\r\n- a\r\n- b\r\n\r\nPara.\r\n'],
    ['no trailing newline', '# T\n\nPara.'],
  ])('trap %s: identity round trip and edit keep parse-equivalence', (_n, md) => {
    expect(preserveSerialize(md, normalizeMarkdown(md))).toBe(md);
    // Edit the last block ("Para." / "Tail.").
    const next = normalizeMarkdown(md);
    const nb = topLevelBlocks(next);
    const edited = replaceBlock(next, nb.length - 1, (s) => `${s} changed`);
    const out = preserveSerialize(md, edited);
    expect(canonical(out)).toBe(canonical(edited));
    // The first block is untouched.
    const first = topLevelBlocks(md)[0]!;
    expect(out.startsWith(md.slice(0, first.end))).toBe(true);
  });
});

describe('extractTitle', () => {
  test('first H1 wins', () => {
    expect(extractTitle('intro\n\n## two\n\n# One **bold**\n\n# Second')).toBe('One bold');
  });
  test('falls back to first text, then Untitled', () => {
    expect(extractTitle('## Sub only\n\ntext')).toBe('Sub only');
    expect(extractTitle('\n\n   \n')).toBe('Untitled');
    expect(extractTitle('')).toBe('Untitled');
  });
  test('setext H1 and whitespace collapse; clipped to 120 chars', () => {
    expect(extractTitle('Hello\n  world\n=====')).toBe('Hello world');
    const t = extractTitle(`# ${'x'.repeat(300)}`);
    expect(t.length).toBe(118);
    expect(t.endsWith('…')).toBe(true);
  });
  test('samples', () => {
    expect(extractTitle(sampleMarkdown(SAMPLE_NAMES[0]))).toBe('Setting Up SAML 2.0 SSO & Role Permissions');
    expect(extractTitle(sampleMarkdown(SAMPLE_NAMES[2]))).toBe('Checkout Flow Visual Audit & Redaction Checklist');
  });
});

describe('findImages / rewriteImageUrls', () => {
  const md = [
    '# T',
    '',
    '![one](./images/a.png)',
    '',
    'Inline ![two](images/b%20c.png "title") and ![](https://x.test/r.png).',
    '',
    '![ref][r]',
    '',
    '[r]: ./images/ref.png',
    '',
    '```',
    '![not an image](./code.png)',
    '```',
  ].join('\n');

  test('finds every image node with offsets, not those in code', () => {
    const refs = findImages(md);
    expect(refs.map((r) => r.url)).toEqual(['./images/a.png', 'images/b%20c.png', 'https://x.test/r.png']);
    for (const r of refs) expect(md.slice(r.start, r.end).startsWith('![')).toBe(true);
    expect(refs[0]!.alt).toBe('one');
    expect(refs[2]!.alt).toBe('');
  });

  test('rewrites only mapped URLs and preserves every other byte', () => {
    const out = rewriteImageUrls(md, (u) => (u.startsWith('http') ? null : `/api/images/${u.length}`));
    expect(out).toBe(
      md
        .replace('./images/a.png', '/api/images/14')
        .replace('images/b%20c.png', '/api/images/16')
        // reference-style image: the definition is rewritten (only images refer to it)
        .replace('./images/ref.png', '/api/images/16'),
    );
    expect(out).toContain('![not an image](./code.png)');
    expect(out).toContain('"title"');
  });

  test('identity map returns the input', () => {
    expect(rewriteImageUrls(md, (u) => u)).toBe(md);
    expect(rewriteImageUrls(md, () => null)).toBe(md);
  });
});

describe('review fixes', () => {
  test('preserveSerialize: large documents stay fast and exact (prefix/suffix trimming + LCS cap)', () => {
    const blocks = Array.from({ length: 6000 }, (_, i) => `Paragraph number ${i} with *some* text.`);
    const original = blocks.join('\n\n') + '\n';
    const edited = [...blocks.slice(0, 3000), 'A brand new paragraph.', ...blocks.slice(3000)].join('\n\n') + '\n';
    const t0 = performance.now();
    const out = preserveSerialize(original, edited);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(out).toBe(edited);
    // Fully different huge documents exceed the table cap but must still serialise to the editor output.
    const other = Array.from({ length: 6000 }, (_, i) => `Different ${i}`).join('\n\n') + '\n';
    expect(canonical(preserveSerialize(original, other))).toBe(canonical(other));
  });
  test('rewriteImageUrls targets the destination, not a title or alt that repeats the URL', () => {
    const map = (u: string) => (u === 'img.png' ? '/api/images/X' : null);
    expect(rewriteImageUrls('![x](img.png "see img.png")', map)).toBe('![x](/api/images/X "see img.png")');
    expect(rewriteImageUrls('![img.png](img.png)', map)).toBe('![img.png](/api/images/X)');
    expect(rewriteImageUrls('![x](<img.png> \'img.png\')', map)).toBe("![x](</api/images/X> 'img.png')");
  });
  test('rewriteImageUrls follows reference-style images but leaves shared link definitions alone', () => {
    const map = (u: string) => (u.endsWith('.png') ? '/api/images/X' : null);
    expect(rewriteImageUrls('![a][ref]\n\n[ref]: ./local.png "t"\n', map)).toBe('![a][ref]\n\n[ref]: /api/images/X "t"\n');
    const shared = '![a][ref] and [a link][ref]\n\n[ref]: ./local.png\n';
    expect(rewriteImageUrls(shared, map)).toBe(shared);
  });
});
