/** Light is the default; dark is only ever an explicit user choice (the OS setting is ignored). */
export type Theme = 'light' | 'dark';
export type ThemePref = Theme;

export const DEFAULT_THEME: Theme = 'light';
export const isThemePref = (v: unknown): v is ThemePref => v === 'light' || v === 'dark';
/** Stored values from older versions ('system') or anything unexpected fall back to light. */
export const parseTheme = (v: unknown): Theme => (v === 'dark' ? 'dark' : DEFAULT_THEME);
