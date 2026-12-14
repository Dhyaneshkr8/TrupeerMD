import { LanguageDescription, LanguageSupport, StreamLanguage, type Language } from '@codemirror/language';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { classHighlighter, highlightCode } from '@lezer/highlight';

/**
 * One language registry + one highlighter (Lezer `classHighlighter` → `tok-*` classes) shared by
 * the editor's CodeMirror code blocks and the print pipeline. Same grammar, same token classes,
 * same CSS (packages/doc-style/document.css) ⇒ identical code colours on screen and in the PDF.
 */

interface LangDef {
  name: string;
  alias: string[];
  support: () => LanguageSupport;
}

const shellSupport = () => new LanguageSupport(StreamLanguage.define(shell));

const DEFS: LangDef[] = [
  { name: 'Bash', alias: ['bash', 'sh', 'shell', 'zsh', 'console'], support: shellSupport },
  { name: 'Go', alias: ['go', 'golang'], support: () => go() },
  { name: 'JSON', alias: ['json'], support: () => json() },
  // JSON-with-comments: the strict JSON grammar would flag every comment as invalid.
  { name: 'JSONC', alias: ['jsonc'], support: () => javascript() },
  { name: 'JavaScript', alias: ['javascript', 'js', 'mjs', 'cjs'], support: () => javascript() },
  { name: 'TypeScript', alias: ['typescript', 'ts'], support: () => javascript({ typescript: true }) },
  { name: 'JSX', alias: ['jsx'], support: () => javascript({ jsx: true }) },
  { name: 'TSX', alias: ['tsx'], support: () => javascript({ jsx: true, typescript: true }) },
  { name: 'SQL', alias: ['sql', 'postgres', 'postgresql', 'psql'], support: () => sql() },
  { name: 'XML', alias: ['xml', 'svg', 'saml', 'plist'], support: () => xml() },
  { name: 'HTML', alias: ['html', 'htm'], support: () => html() },
  { name: 'YAML', alias: ['yaml', 'yml'], support: () => yaml() },
  { name: 'Python', alias: ['python', 'py'], support: () => python() },
  { name: 'CSS', alias: ['css'], support: () => css() },
  { name: 'Markdown', alias: ['markdown', 'md'], support: () => markdown() },
];

const supports = new Map<LangDef, LanguageSupport>();
/** One memoised, lazily built support object per language (grammars are only constructed when first used). */
const supportOf = (d: LangDef): LanguageSupport => {
  let s = supports.get(d);
  if (!s) supports.set(d, (s = d.support()));
  return s;
};

/** For Milkdown/CodeMirror code blocks (`languages` option). Loaded on demand. */
export const languages: LanguageDescription[] = DEFS.map((d) =>
  LanguageDescription.of({ name: d.name, alias: d.alias, load: async () => supportOf(d) }),
);

const cache = new Map<string, Language | null>();

export function languageFor(id: string | null | undefined): Language | null {
  const key = (id ?? '').trim().toLowerCase();
  if (!key || key === 'text' || key === 'txt' || key === 'plain' || key === 'plaintext') return null;
  if (cache.has(key)) return cache.get(key)!;
  const def = DEFS.find((d) => d.alias.includes(key) || d.name.toLowerCase() === key);
  const lang = def ? supportOf(def).language : null;
  cache.set(key, lang);
  return lang;
}

export interface Token {
  text: string;
  /** Space-separated `tok-*` classes, or '' for unstyled text. */
  classes: string;
}

/** Tokenise code into styled runs (newlines are emitted as their own plain tokens). */
export function tokenize(code: string, lang: string | null | undefined): Token[] {
  const language = languageFor(lang);
  if (!language) return [{ text: code, classes: '' }];
  const out: Token[] = [];
  try {
    const tree = language.parser.parse(code);
    highlightCode(
      code,
      tree,
      classHighlighter,
      (text, classes) => out.push({ text, classes }),
      () => out.push({ text: '\n', classes: '' }),
    );
  } catch {
    return [{ text: code, classes: '' }];
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML for the inside of a `<code>` element. */
export function highlightToHtml(code: string, lang: string | null | undefined): string {
  return tokenize(code, lang)
    .map((t) => (t.classes ? `<span class="${t.classes}">${esc(t.text)}</span>` : esc(t.text)))
    .join('');
}
