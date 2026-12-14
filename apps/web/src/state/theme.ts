import { create } from 'zustand';

import { parseTheme, type Theme } from './themeLogic.ts';

export type { Theme };
export type ThemePref = Theme;

const KEY = 'truppermd.theme';

function load(): Theme {
  try {
    return parseTheme(localStorage.getItem(KEY));
  } catch {
    return parseTheme(null);
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

interface ThemeState {
  /** The user's choice; also the applied theme (there is no "follow the system" mode). */
  theme: Theme;
  setTheme(theme: Theme): void;
}

export const useTheme = create<ThemeState>((set) => {
  const theme = load();
  apply(theme);
  return {
    theme,
    setTheme: (t) => {
      try {
        localStorage.setItem(KEY, t);
      } catch {
        /* private mode: still applies for this session */
      }
      apply(t);
      set({ theme: t });
    },
  };
});
