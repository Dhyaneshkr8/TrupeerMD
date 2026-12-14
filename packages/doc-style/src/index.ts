import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Node-side access to the shared document styles and the exact font files the editor loads.
 * (The web app imports the CSS files directly through Vite.)
 */
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

let cachedCss: string | undefined;
/** Read once: the file never changes while the process runs. */
export const documentCss = (): string => (cachedCss ??= fs.readFileSync(path.join(here, 'document.css'), 'utf8'));

export interface FontFile {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  file: string;
  unicodeRange?: string;
}

export const DOC_FONTS: FontFile[] = [
  { family: 'Inter', weight: 400, style: 'normal', file: require.resolve('inter-ui/web/Inter-Regular.woff2') },
  { family: 'Inter', weight: 400, style: 'italic', file: require.resolve('inter-ui/web/Inter-Italic.woff2') },
  { family: 'Inter', weight: 500, style: 'normal', file: require.resolve('inter-ui/web/Inter-Medium.woff2') },
  { family: 'Inter', weight: 600, style: 'normal', file: require.resolve('inter-ui/web/Inter-SemiBold.woff2') },
  { family: 'Inter', weight: 600, style: 'italic', file: require.resolve('inter-ui/web/Inter-SemiBoldItalic.woff2') },
  { family: 'Inter', weight: 700, style: 'normal', file: require.resolve('inter-ui/web/Inter-Bold.woff2') },
  { family: 'Inter', weight: 700, style: 'italic', file: require.resolve('inter-ui/web/Inter-BoldItalic.woff2') },
  {
    family: 'JetBrains Mono',
    weight: 400,
    style: 'normal',
    file: require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'),
    unicodeRange: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2190-2199,U+2212,U+2215',
  },
  {
    family: 'JetBrains Mono',
    weight: 400,
    style: 'normal',
    file: require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-ext-400-normal.woff2'),
    unicodeRange: 'U+0100-02AF,U+0304,U+0308,U+0329,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  },
  {
    family: 'JetBrains Mono',
    weight: 700,
    style: 'normal',
    file: require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2'),
  },
];

/** Escape a value for a single-quoted CSS url('…'). */
const cssUrl = (s: string) => s.replace(/[\\'\n\r)<]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `);

/** `@font-face` rules pointing at `${baseUrl}/<basename>`. */
export function fontFaceCss(baseUrl: string): string {
  const base = cssUrl(baseUrl);
  return DOC_FONTS.map(
    (f) =>
      `@font-face{font-family:'${f.family}';src:url('${base}/${path.basename(f.file)}') format('woff2');` +
      `font-weight:${f.weight};font-style:${f.style};font-display:block;${f.unicodeRange ? `unicode-range:${f.unicodeRange};` : ''}}`,
  ).join('\n');
}
