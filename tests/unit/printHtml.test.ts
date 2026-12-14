import { describe, expect, test } from 'vitest';
import { contentBoxPx, printFigureBox, type ImageEdits, type PageSize } from '@truppermd/shared';
import { buildPrintHtml, type PrintFigure } from '../../apps/server/src/render/printHtml.ts';
import { cssString, printCss } from '../../apps/server/src/render/printCss.ts';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const EMPTY: ImageEdits = { version: 2, crop: null, annotations: [] };

function figures(pageSize: PageSize, sizes: Record<string, [number, number]>, editsById: Record<string, ImageEdits> = {}) {
  return (id: string): PrintFigure | null => {
    const s = sizes[id];
    if (!s) return null;
    const box = printFigureBox(s[0], s[1], pageSize);
    return { src: `http://truppermd.print/raster/${id}.png`, width: box.width, height: box.height, imgW: s[0], imgH: s[1], edits: editsById[id] ?? EMPTY, hasAlpha: false };
  };
}
const build = (markdown: string, pageSize: PageSize = 'A4', fig = figures(pageSize, { [ID1]: [3840, 2160], [ID2]: [1920, 3740] })) =>
  buildPrintHtml({ title: 'T', markdown, pageSize, css: '', figure: fig });
const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

describe('buildPrintHtml', () => {
  test.each(['A4', 'Letter'] as const)('%s: figures are sized within the content box', (size) => {
    const { html } = build(`# Doc\n\n![4k](/api/images/${ID1})\n\n## Tall\n\n![tall](/api/images/${ID2})\n`, size);
    const box = contentBoxPx(size);
    const widths = [...html.matchAll(/<figure[^>]*style="width:([\d.]+)px[^"]*aspect-ratio:([\d.]+) \/ ([\d.]+)/g)];
    expect(widths).toHaveLength(2);
    for (const [, w, aw, ah] of widths) {
      expect(Number(w)).toBeLessThanOrEqual(box.w + 0.01);
      expect(Number(ah)).toBeLessThanOrEqual(box.h);
      expect(Number(aw)).toBe(Number(w));
    }
    expect(html).toContain('<img class="shot-base" src="http://truppermd.print/raster/');
    expect(html).toContain('class="shot-overlay"');
  });

  test('heading + next block wrapped in .kwn (including heading runs and figures)', () => {
    const { html } = build(`# A\n\n## B\n\nParagraph after headings.\n\n### C\n\n![x](/api/images/${ID1})\n`);
    const kwns = [...html.matchAll(/<div class="kwn">([\s\S]*?)<\/div>(?=<|$)/g)].map((m) => m[1]!);
    expect(kwns.some((k) => /<h1>A<\/h1>/.test(k) && /<h2>B<\/h2>/.test(k) && k.includes('Paragraph after headings.'))).toBe(true);
    expect(html).toMatch(/<div class="kwn"><h3>C<\/h3>\s*<figure/);
  });

  test('every heading lives inside a kwn group (no orphan candidates)', () => {
    const md = Array.from({ length: 8 }, (_, i) => `## Heading ${i}\n\n${'Body text. '.repeat(20 + i * 10)}`).join('\n\n');
    const { html } = build(md);
    const headings = html.match(/<h2>/g)!.length;
    const inKwn = html.match(/<div class="kwn"><h2>/g)?.length ?? 0;
    expect(inKwn).toBe(headings);
  });

  test('long code block after a heading splits into kwn-head + kwn-cont, preserving all text', () => {
    const code = Array.from({ length: 60 }, (_, i) => `\tline ${i} <tag> & "q" := ${i * 2}`).join('\n');
    const { html } = build(`## Big code\n\n\`\`\`go\n${code}\n\`\`\`\n`);
    const pres = [...html.matchAll(/<pre([^>]*)>([\s\S]*?)<\/pre>/g)];
    expect(pres).toHaveLength(2);
    expect(pres[0]![1]).toContain('kwn-head');
    expect(pres[1]![1]).toContain('kwn-cont');
    expect(html).toMatch(/<div class="kwn"><h2>Big code<\/h2>\s*<pre[^>]*kwn-head/);
    const head = decode(pres[0]![2]!);
    const rest = decode(pres[1]![2]!);
    expect(head.split('\n')).toHaveLength(6);
    expect(`${head}\n${rest}`).toBe(code);
    expect(html).toContain('tok-');
  });

  test('long list after a heading keeps the first item with it; numbering continues', () => {
    const items = Array.from({ length: 40 }, (_, i) => `${i + 1}. ${'Item text that is long enough. '.repeat(6)}${i}`).join('\n');
    const { html } = build(`## Steps\n\n${items}\n`);
    expect(html).toMatch(/<div class="kwn"><h2>Steps<\/h2>\s*<ol class="kwn-head">/);
    expect(html).toMatch(/<ol class="kwn-cont" start="2">/);
  });

  test('external image → placeholder + warning; missing alt and missing image → warnings', () => {
    const { html, warnings } = build(`# D\n\n![remote](https://evil.example/track.png)\n\n![](/api/images/${ID1})\n\n![gone](/api/images/33333333-3333-4333-8333-333333333333)\n`);
    expect(html).not.toContain('evil.example/track.png"');
    expect(html).not.toMatch(/<img[^>]+src="https:/);
    expect(html).toContain('External image not embedded — remote');
    expect(html).toContain('Missing image — gone');
    expect(warnings.map((w) => w.code).sort()).toEqual(['external_image', 'missing_alt', 'missing_image']);
  });

  test('raw HTML and dangerous URLs in markdown are sanitised', () => {
    const md = [
      '# X',
      '',
      '<script>alert(1)</script>',
      '',
      'Inline <img src=x onerror="alert(2)"> and <a href="javascript:alert(3)">link</a> <iframe src="https://e.x"></iframe>',
      '',
      '[js link](javascript:alert(4)) and [data](data:text/html;base64,PHNjcmlwdD4=)',
      '',
      '<style>body{display:none}</style>',
      '',
      '| a | b |',
      '|---|---|',
      '| `<workspace>` | `x \\| y` |',
    ].join('\n');
    const { html } = build(md);
    const body = html.slice(html.indexOf('<main'));
    expect(body).not.toMatch(/<script/i);
    expect(body).not.toMatch(/onerror/i);
    expect(body).not.toMatch(/javascript:/i);
    expect(body).not.toMatch(/<iframe/i);
    expect(body).not.toMatch(/<style/i);
    expect(body).not.toMatch(/href="data:/i);
    expect(decode(body)).toContain('<workspace>');
    expect(decode(body)).toContain('x | y');
  });

  test('annotation text in overlays stays inert; title is escaped', () => {
    const edits: ImageEdits = {
      version: 2,
      crop: { x: 10, y: 20, w: 300, h: 200 },
      annotations: [{ id: 't', type: 'text', x: 0, y: 0, text: '</svg><script>alert(1)</script>', fontSize: 20, color: '#000000', style: 'plain', background: null, w: 10, h: 10 }],
    };
    const { html } = buildPrintHtml({
      title: '</title><script>x</script>',
      markdown: `![a](/api/images/${ID1})`,
      pageSize: 'A4',
      css: '',
      figure: figures('A4', { [ID1]: [800, 600] }, { [ID1]: edits }),
    });
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('viewBox="10 20 300 200"');
    expect(html).toContain('&lt;/svg&gt;&lt;script&gt;');
  });

  test('task lists keep disabled checkboxes; code languages kept', () => {
    const { html } = build('- [ ] todo\n- [x] done\n\n```sql\nSELECT 1;\n```\n');
    expect(html).toMatch(/<input type="checkbox" disabled>/);
    expect(html).toMatch(/<input type="checkbox" checked disabled>/);
    expect(html).toContain('data-lang="sql"');
  });

  test('small tables, short code and quotes are marked keep', () => {
    const { html } = build('| a |\n|---|\n| 1 |\n\n```\nx\n```\n\n> quote\n');
    expect(html).toContain('<table class="keep">');
    expect(html).toMatch(/<pre class="keep"/);
    expect(html).toContain('<blockquote class="keep">');
  });

  test('deterministic output', () => {
    const md = `# A\n\n![x](/api/images/${ID1})\n\n\`\`\`go\nfunc a() {}\n\`\`\`\n`;
    expect(build(md).html).toBe(build(md).html);
  });
});

describe('printCss', () => {
  test('page size, footer counter and title escaping', () => {
    const css = printCss({ pageSize: 'Letter', title: 'a"b\\c\nd', fontBaseUrl: 'http://truppermd.print/fonts' });
    expect(css).toContain('size: Letter;');
    expect(css).toContain('counter(page) " / " counter(pages)');
    expect(css).toContain(cssString('a"b\\c\nd'));
    expect(cssString('a"b\\c\nd')).toBe('"a\\"b\\\\c d"');
  });
});
