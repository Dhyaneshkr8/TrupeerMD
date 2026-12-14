import { documentCss, fontFaceCss } from '@truppermd/doc-style';
import { PAGE_MARGIN_MM, type PageSize } from '@truppermd/shared';

/** CSS string literal (for `content:` in @page margin boxes). */
export function cssString(s: string): string {
  // `<` becomes a CSS escape so a title like "</style><script>" cannot close the surrounding <style>.
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r\f]/g, ' ').replace(/</g, '\\3c ')}"`;
}

/**
 * Print = the editor's document.css + pagination rules only. Fragmentation follows the
 * Typst/Prince model: figures and sticky groups are unbreakable, headings keep with next,
 * table headers repeat and rows never split.
 */
export function printCss(opts: { pageSize: PageSize; title: string; fontBaseUrl: string }): string {
  const m = PAGE_MARGIN_MM;
  const margin = `font-family:'Inter';font-size:8pt;color:#8a857e;`;
  return `
${fontFaceCss(opts.fontBaseUrl)}
${documentCss()}

@page {
  size: ${opts.pageSize};
  margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm;
  @bottom-left { content: ${cssString(opts.title)}; ${margin} vertical-align: middle; }
  @bottom-right { content: counter(page) " / " counter(pages); ${margin} vertical-align: middle; }
}
html, body { margin: 0; padding: 0; background: #fff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
main.doc-content { width: 100%; }
/* Contextual alternates/ligatures (JetBrains Mono ":=" ">=", Inter "3×4") map to wrong or empty
   ToUnicode entries in Chromium's PDF text layer, so copied text would be corrupted. */
.doc-content, .doc-content * { font-variant-ligatures: none; }
main.doc-content > :first-child { margin-top: 0; }

/* Never split these. */
.doc-content figure.shot, .doc-content .kwn, .doc-content table.keep, .doc-content .shot-missing,
.doc-content blockquote.keep, .doc-content pre.keep {
  break-inside: avoid;
}
.doc-content h1, .doc-content h2, .doc-content h3, .doc-content h4, .doc-content h5, .doc-content h6 {
  break-after: avoid;
  break-inside: avoid;
}
.doc-content .kwn > :last-child { margin-bottom: 0; }
.doc-content .kwn + * { margin-top: 0; }
.doc-content .kwn-cont { margin-top: 0 !important; }
.doc-content pre.kwn-head { margin-bottom: 0; border-bottom-left-radius: 0; border-bottom-right-radius: 0; border-bottom: 0; padding-bottom: 0; }
.doc-content pre.kwn-cont { border-top-left-radius: 0; border-top-right-radius: 0; border-top: 0; padding-top: 0; }
.doc-content ul.kwn-head, .doc-content ol.kwn-head { margin-bottom: 0; }

/* Tables (Prince-style): repeat header row on every page, never split a row. */
.doc-content thead { display: table-header-group; }
.doc-content tr, .doc-content th, .doc-content td { break-inside: avoid; }

/* Code: wrap instead of clipping at the page edge (screens scroll; paper cannot). */
.doc-content pre { white-space: pre-wrap; overflow: visible; }
.doc-content pre code { white-space: inherit; }

.doc-content p, .doc-content li { orphans: 3; widows: 3; }
.doc-content li { break-inside: avoid; }
.doc-content a { text-decoration: underline; text-decoration-thickness: 0.5px; }
`;
}
