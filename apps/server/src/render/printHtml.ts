import type { Element, ElementContent, Root, RootContent, Text } from 'hast';
import { toHtml } from 'hast-util-to-html';
import { toString as hastToString } from 'hast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';
import { unified } from 'unified';
import { overlaySvg } from '@truppermd/annotations';
import { tokenize } from '@truppermd/highlight';
import {
  contentBoxPx,
  imageIdFromUrl,
  type ExportWarning,
  type ImageEdits,
  type PageSize,
} from '@truppermd/shared';

export interface PrintFigure {
  /** URL the print page loads the base raster from. */
  src: string;
  /** CSS px box. */
  width: number;
  height: number;
  /** Original image size (overlay coordinates). */
  imgW: number;
  imgH: number;
  edits: ImageEdits;
  hasAlpha: boolean;
}

export interface PrintHtmlInput {
  title: string;
  markdown: string;
  pageSize: PageSize;
  css: string;
  figure: (imageId: string) => PrintFigure | null;
}

const schema: SanitizeSchema = {
  ...defaultSchema,
  // No id clobbering needed — we do not emit ids; keep task-list checkboxes and code languages.
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ['className', /^language-[\w+-]+$/]],
    input: [...(defaultSchema.attributes?.input ?? []), ['type', 'checkbox'], 'checked', 'disabled'],
    li: [...(defaultSchema.attributes?.li ?? []), ['className', 'task-list-item']],
    ul: [...(defaultSchema.attributes?.ul ?? []), ['className', 'contains-task-list']],
    ol: [...(defaultSchema.attributes?.ol ?? []), ['className', 'contains-task-list']],
  },
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSanitize, schema);

const el = (tagName: string, properties: Element['properties'], children: ElementContent[] = []): Element => ({
  type: 'element',
  tagName,
  properties,
  children,
});
const text = (value: string): Text => ({ type: 'text', value });
const isWs = (n: RootContent | ElementContent) => n.type === 'text' && !n.value.trim();
const isHeading = (n: RootContent | undefined): n is Element =>
  !!n && n.type === 'element' && /^h[1-6]$/.test(n.tagName);

const classes = (n: Element): string[] => {
  const c = n.properties?.className as unknown;
  return Array.isArray(c) ? c.map(String) : typeof c === 'string' ? c.split(/\s+/) : [];
};
const addClass = (n: Element, c: string) => {
  n.properties = { ...n.properties, className: [...classes(n), c] };
};

/** Replace image-only paragraphs with figures; inline images become inline figures. */
function injectFigures(tree: Root, input: PrintHtmlInput, warnings: ExportWarning[]) {
  const seen = new Set<string>();
  const warn = (w: ExportWarning) => {
    const k = `${w.code}|${w.message}`;
    if (!seen.has(k)) warnings.push(w), seen.add(k);
  };
  const figureFor = (img: Element): Element => {
    const src = String(img.properties?.src ?? '');
    const alt = String(img.properties?.alt ?? '');
    if (!alt.trim()) warn({ code: 'missing_alt', message: `An image has no alt text (${src.slice(0, 80)})` });
    const id = imageIdFromUrl(src);
    if (!id) {
      warn({ code: 'external_image', message: `External image not embedded: ${src.slice(0, 120)}` });
      return el('div', { className: ['shot-missing'] }, [text(`External image not embedded${alt ? ` — ${alt}` : ''}`)]);
    }
    const f = input.figure(id);
    if (!f) {
      warn({ code: 'missing_image', message: `Image not found: ${alt || id}` });
      return el('div', { className: ['shot-missing'] }, [text(`Missing image${alt ? ` — ${alt}` : ''}`)]);
    }
    return el(
      'figure',
      {
        className: f.hasAlpha ? ['shot', 'alpha'] : ['shot'],
        style: `width:${f.width}px;max-width:100%;aspect-ratio:${f.width} / ${f.height}`,
        dataH: f.height,
      },
      [
        el('img', { className: ['shot-base'], src: f.src, alt, width: f.width, height: f.height }),
        { type: 'raw', value: overlaySvg(f.edits, f.imgW, f.imgH) } as unknown as ElementContent,
      ],
    );
  };

  const walk = (parent: Root | Element) => {
    const out: (RootContent | ElementContent)[] = [];
    for (const child of parent.children) {
      if (child.type !== 'element') {
        out.push(child);
        continue;
      }
      if (child.tagName === 'p') {
        const meaningful = child.children.filter((c) => !isWs(c) && !(c.type === 'element' && c.tagName === 'br'));
        if (meaningful.length > 0 && meaningful.every((c) => c.type === 'element' && c.tagName === 'img')) {
          for (const img of meaningful) out.push(figureFor(img as Element));
          continue;
        }
      }
      if (child.tagName === 'img') {
        out.push(figureFor(child));
        continue;
      }
      walk(child);
      out.push(child);
    }
    parent.children = out as typeof parent.children;
  };
  walk(tree);
}

/** Syntax highlighting with the same Lezer grammars + token classes the editor uses. */
function highlightCode(tree: Root) {
  const visitEl = (n: Root | Element) => {
    for (const c of n.children) {
      if (c.type !== 'element') continue;
      if (c.tagName === 'pre') {
        const code = c.children.find((x): x is Element => x.type === 'element' && x.tagName === 'code');
        if (code) {
          const lang = classes(code)
            .find((k) => k.startsWith('language-'))
            ?.slice('language-'.length);
          const src = hastToString(code).replace(/\n$/, '');
          code.children = tokenize(src, lang).map((t) =>
            t.classes ? el('span', { className: t.classes.split(' ') }, [text(t.text)]) : text(t.text),
          );
          if (lang) c.properties = { ...c.properties, dataLang: lang };
        }
        continue;
      }
      visitEl(c);
    }
  };
  visitEl(tree);
}

const PAGE_FRACTION_FOR_GROUP = 0.42;

/** Rough rendered height (CSS px) — only used to decide how to keep a heading with its block. */
function blockWeight(n: RootContent, contentW: number): number {
  if (n.type !== 'element') return 0;
  const charsPerLine = Math.max(20, contentW / 7.4);
  const textH = (s: string, lh: number) => Math.max(1, Math.ceil(s.length / charsPerLine)) * lh;
  switch (n.tagName) {
    case 'figure': {
      return (Number(n.properties?.dataH) || 300) + 28;
    }
    case 'pre':
      return hastToString(n).split('\n').length * 20 + 30;
    case 'table':
      return (hastToString(n).split('\n').filter((l) => l.trim()).length || 1) * 30 + 20;
    case 'ul':
    case 'ol':
      return n.children
        .filter((c): c is Element => c.type === 'element')
        .reduce((s, li) => s + textH(hastToString(li), 24) + 4, 16);
    default:
      return textH(hastToString(n), 24) + 16;
  }
}

/**
 * Typst-style sticky grouping. A heading (or run of headings, or an intro paragraph ending in ':')
 * is wrapped with the block that follows in an unbreakable `.kwn` group so it can never be
 * orphaned at the bottom of a page. If the following block is too big to move as a whole, only
 * its head (first code lines / first list item) joins the group and the rest continues normally.
 */
function keepWithNext(tree: Root, pageSize: PageSize) {
  const box = contentBoxPx(pageSize);
  const limit = box.h * PAGE_FRACTION_FOR_GROUP;
  const nodes = tree.children.filter((n) => !isWs(n));
  const out: RootContent[] = [];
  let i = 0;
  const isIntro = (n: RootContent | undefined) =>
    !!n && n.type === 'element' && n.tagName === 'p' && /:\s*$/.test(hastToString(n)) && hastToString(n).length < 400;

  while (i < nodes.length) {
    const n = nodes[i]!;
    if (!isHeading(n) && !isIntro(n)) {
      out.push(n);
      i++;
      continue;
    }
    // Collect the sticky run: headings / intro paragraphs.
    const run: RootContent[] = [];
    let weight = 0;
    while (i < nodes.length && (isHeading(nodes[i]) || isIntro(nodes[i])) && run.length < 4) {
      run.push(nodes[i]!);
      weight += blockWeight(nodes[i]!, box.w);
      i++;
    }
    const next = nodes[i];
    if (!next || next.type !== 'element') {
      out.push(...run);
      continue;
    }
    const nextW = blockWeight(next, box.w);
    if (weight + nextW <= limit || next.tagName === 'figure' || next.tagName === 'div') {
      out.push(el('div', { className: ['kwn'] }, [...(run as ElementContent[]), next]));
      i++;
      continue;
    }
    const split = splitHead(next);
    if (split) {
      out.push(el('div', { className: ['kwn'] }, [...(run as ElementContent[]), split.head]));
      out.push(split.rest);
      i++;
      continue;
    }
    // Other large blocks: heading keeps with the block's first line via break-after: avoid.
    out.push(...run);
  }
  tree.children = out;
}

function splitHead(n: Element): { head: Element; rest: Element } | null {
  if (n.tagName === 'pre') {
    const code = n.children.find((x): x is Element => x.type === 'element' && x.tagName === 'code');
    if (!code) return null;
    // Split the token stream after the 6th newline.
    const headKids: ElementContent[] = [];
    const restKids: ElementContent[] = [];
    let lines = 0;
    for (const t of code.children) {
      const target = lines < 6 ? headKids : restKids;
      if (lines < 6 && t.type === 'text' && t.value.includes('\n')) {
        const parts = t.value.split('\n');
        let acc = '';
        for (let k = 0; k < parts.length; k++) {
          if (lines >= 6) {
            restKids.push(text(parts.slice(k).join('\n')));
            break;
          }
          acc += parts[k];
          if (k < parts.length - 1) {
            acc += '\n';
            lines++;
          }
        }
        if (acc) headKids.push(text(acc));
        continue;
      }
      target.push(t);
    }
    if (!restKids.length) return null;
    // Drop the trailing newline of the head so the boundary is seamless.
    const last = headKids[headKids.length - 1];
    if (last?.type === 'text') last.value = last.value.replace(/\n$/, '');
    const mk = (kids: ElementContent[], cls: string) =>
      el('pre', { ...n.properties, className: [...classes(n), cls] }, [el('code', { ...code.properties }, kids)]);
    return { head: mk(headKids, 'kwn-head'), rest: mk(restKids, 'kwn-cont') };
  }
  if (n.tagName === 'ul' || n.tagName === 'ol') {
    const items = n.children.filter((c): c is Element => c.type === 'element' && c.tagName === 'li');
    if (items.length < 2) return null;
    const [first, ...others] = items;
    const start = Number(n.properties?.start ?? 1) || 1;
    const head = el(n.tagName, { ...n.properties, className: [...classes(n), 'kwn-head'] }, [first!]);
    const restProps: Element['properties'] = { ...n.properties, className: [...classes(n), 'kwn-cont'] };
    if (n.tagName === 'ol') restProps.start = start + 1;
    return { head, rest: el(n.tagName, restProps, others) };
  }
  return null;
}

/** Small tables never split; long ones split between rows with a repeated header. */
function markBlocks(tree: Root) {
  const visitEl = (n: Root | Element) => {
    for (const c of n.children) {
      if (c.type !== 'element') continue;
      if (c.tagName === 'table') {
        const rows = hastToString(c).split('\n').filter((l) => l.trim()).length;
        let trs = 0;
        const countTr = (x: Element) =>
          x.children.forEach((k) => k.type === 'element' && (k.tagName === 'tr' ? trs++ : countTr(k)));
        countTr(c);
        if ((trs || rows) <= 12) addClass(c, 'keep');
      }
      if (c.tagName === 'blockquote' && hastToString(c).length < 600) addClass(c, 'keep');
      if (c.tagName === 'pre' && hastToString(c).split('\n').length <= 18) addClass(c, 'keep');
      visitEl(c);
    }
  };
  visitEl(tree);
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildPrintHtml(input: PrintHtmlInput): { html: string; warnings: ExportWarning[] } {
  const warnings: ExportWarning[] = [];
  const mdast = processor.parse(input.markdown);
  const tree = processor.runSync(mdast) as Root;
  injectFigures(tree, input, warnings);
  highlightCode(tree);
  markBlocks(tree);
  keepWithNext(tree, input.pageSize);
  const body = toHtml(tree, { allowDangerousHtml: true });
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>` +
    `<style>${input.css}</style></head><body><main class="doc-content">${body}</main></body></html>`;
  return { html, warnings };
}
