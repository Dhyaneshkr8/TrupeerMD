import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECTIONS, SHORTCUTS } from '../../apps/web/src/app/shortcuts.ts';

const app = fs.readFileSync('apps/web/src/app/App.tsx', 'utf8');

describe('shortcut list', () => {
  const items = SECTIONS.flatMap((s) => s.items.map((i) => ({ section: s.id, ...i })));

  it('has a label and either keys or typed markdown for every row', () => {
    for (const i of items) {
      expect(i.label.trim(), i.label).not.toBe('');
      expect(Boolean(i.keys?.length) || Boolean(i.type), `${i.section}/${i.label}`).toBe(true);
    }
  });

  it('does not list the same chord twice within a section', () => {
    for (const s of SECTIONS) {
      const seen = new Map<string, string>();
      for (const i of s.items) {
        // Context-sensitive chords (Enter/Tab inside tables, lists, crops) legitimately repeat.
        for (const k of i.keys ?? []) {
          if (/^(Enter|Tab|Shift\+Tab|Shift\+Enter|Esc|Mod\+Z|Mod\+Shift\+Z)$/.test(k)) continue;
          expect(seen.get(k), `${s.id}: ${k} is on both "${seen.get(k)}" and "${i.label}"`).toBeUndefined();
          seen.set(k, i.label);
        }
      }
    }
  });
});

/** The list is hand-maintained ("keep this in sync"): pin the global chords to what App.tsx handles. */
describe('global shortcuts match the handlers in App.tsx', () => {
  const handled: Array<[label: string, chord: string, code: string]> = [
    ['history', SHORTCUTS.history, "'KeyH'"],
    ['reading', SHORTCUTS.reading, "'KeyE'"],
    ['rename', SHORTCUTS.rename, "'F2'"],
    ['shortcuts dialog', SHORTCUTS.shortcuts[0]!, "'Slash'"],
    ['find in document', 'Mod+F', "'KeyF'"],
    ['search all documents', 'Mod+Shift+F', "'KeyF'"],
    ['tab jump', 'Alt+1–9', 'Digit'],
    ['next tab', 'Alt+Shift+]', "'BracketRight'"],
    ['previous tab', 'Alt+Shift+[', "'BracketLeft'"],
    ['close tab', 'Alt+W', "'KeyW'"],
  ];
  it.each(handled)('%s (%s)', (_label, chord, code) => {
    expect(app).toContain(code);
    const listed = SECTIONS.flatMap((s) => s.items).some((i) => i.keys?.includes(chord));
    expect(listed || chord === SHORTCUTS.shortcuts[0], `${chord} must be listed in the shortcuts dialog`).toBe(true);
  });
});
