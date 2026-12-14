import { Fragment } from 'react';
import { isMac } from './platform.ts';

type Cap = { glyph: string; name: string };

const MAC: Record<string, Cap> = {
  Mod: { glyph: '⌘', name: 'Command' },
  Ctrl: { glyph: '⌃', name: 'Control' },
  Alt: { glyph: '⌥', name: 'Option' },
  Shift: { glyph: '⇧', name: 'Shift' },
  Enter: { glyph: '↵', name: 'Return' },
  Backspace: { glyph: '⌫', name: 'Delete' },
  Esc: { glyph: 'esc', name: 'Escape' },
  Tab: { glyph: '⇥', name: 'Tab' },
};
const PC: Record<string, Cap> = {
  Mod: { glyph: 'Ctrl', name: 'Control' },
  Ctrl: { glyph: 'Ctrl', name: 'Control' },
  Alt: { glyph: 'Alt', name: 'Alt' },
  Shift: { glyph: 'Shift', name: 'Shift' },
  Enter: { glyph: 'Enter', name: 'Enter' },
  Backspace: { glyph: 'Backspace', name: 'Backspace' },
  Esc: { glyph: 'Esc', name: 'Escape' },
  Tab: { glyph: 'Tab', name: 'Tab' },
};
const COMMON: Record<string, Cap> = {
  Space: { glyph: 'Space', name: 'Space' },
  Plus: { glyph: '+', name: 'Plus' },
  Minus: { glyph: '−', name: 'Minus' },
  Arrows: { glyph: '↑↓←→', name: 'Arrow keys' },
};
// Apple HIG modifier order (⌃⌥⇧⌘); Windows convention is Ctrl+Alt+Shift.
const ORDER = isMac ? ['Ctrl', 'Alt', 'Shift', 'Mod'] : ['Mod', 'Ctrl', 'Alt', 'Shift'];

/** Splits a combo like "Mod+Shift+H" into platform keycaps, modifiers first in platform order. */
function caps(combo: string): Cap[] {
  const table = isMac ? MAC : PC;
  const parts = combo.split('+');
  const rank = (p: string) => (ORDER.includes(p) ? ORDER.indexOf(p) : ORDER.length);
  return [...parts]
    .sort((a, b) => rank(a) - rank(b))
    .map((p) => table[p] ?? COMMON[p] ?? { glyph: p.length === 1 ? p.toUpperCase() : p, name: p });
}

function comboLabel(combo: string): string {
  return caps(combo)
    .map((c) => c.name)
    .join(' ');
}

/** One combo, one keycap per key. */
export function Keys({ combo }: { combo: string }) {
  return (
    <span className="keys" aria-label={comboLabel(combo)} role="img">
      {caps(combo).map((c, i) => (
        <kbd key={i} aria-hidden>
          {c.glyph}
        </kbd>
      ))}
    </span>
  );
}

/** Alternative combos for the same action, separated by a quiet "or". */
export function KeyAlternatives({ combos }: { combos: string[] }) {
  return (
    <span className="key-alts">
      {combos.map((c, i) => (
        <Fragment key={c}>
          {i > 0 && <span className="key-or">or</span>}
          <Keys combo={c} />
        </Fragment>
      ))}
    </span>
  );
}
