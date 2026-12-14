/**
 * Load the exact font files the PDF renderer embeds (packages/doc-style DOC_FONTS), so text in the
 * editor and on paper has identical metrics. Fraunces (display) is UI-only.
 */
import interRegular from 'inter-ui/web/Inter-Regular.woff2?url';
import interItalic from 'inter-ui/web/Inter-Italic.woff2?url';
import interMedium from 'inter-ui/web/Inter-Medium.woff2?url';
import interSemiBold from 'inter-ui/web/Inter-SemiBold.woff2?url';
import interSemiBoldItalic from 'inter-ui/web/Inter-SemiBoldItalic.woff2?url';
import interBold from 'inter-ui/web/Inter-Bold.woff2?url';
import interBoldItalic from 'inter-ui/web/Inter-BoldItalic.woff2?url';
import monoLatin from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?url';
import monoLatinExt from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-ext-400-normal.woff2?url';
import monoBold from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2?url';
import '@fontsource/fraunces/500.css';
import '@fontsource/fraunces/600.css';

const faces: [string, string, string, string, string?][] = [
  ['Inter', interRegular, '400', 'normal'],
  ['Inter', interItalic, '400', 'italic'],
  ['Inter', interMedium, '500', 'normal'],
  ['Inter', interSemiBold, '600', 'normal'],
  ['Inter', interSemiBoldItalic, '600', 'italic'],
  ['Inter', interBold, '700', 'normal'],
  ['Inter', interBoldItalic, '700', 'italic'],
  ['JetBrains Mono', monoLatin, '400', 'normal', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+2074,U+20AC,U+2122,U+2190-2199,U+2212,U+2215'],
  ['JetBrains Mono', monoLatinExt, '400', 'normal', 'U+0100-02AF,U+0304,U+0308,U+0329,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'],
  ['JetBrains Mono', monoBold, '700', 'normal'],
];

for (const [family, url, weight, style, unicodeRange] of faces) {
  const f = new FontFace(family, `url(${url}) format('woff2')`, { weight, style, display: 'swap', ...(unicodeRange ? { unicodeRange } : {}) });
  document.fonts.add(f);
  void f.load().catch(() => undefined);
}
