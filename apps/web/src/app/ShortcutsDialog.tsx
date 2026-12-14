import * as Dialog from '@radix-ui/react-dialog';
import { Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUi } from '../state/store.ts';
import { KeyAlternatives, Keys } from '../ui/Keys.tsx';
import { SECTIONS, SHORTCUTS, type ShortcutItem, type ShortcutSection } from './shortcuts.ts';

const matches = (item: ShortcutItem, section: ShortcutSection, q: string) =>
  `${item.label} ${item.keywords ?? ''} ${item.type ?? ''} ${section.title}`.toLowerCase().includes(q);

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog shortcuts" aria-describedby={undefined}>
          {open && <ShortcutsBody />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ShortcutsBody() {
  const [query, setQuery] = useState('');
  // Opened from the screenshot editor: its shortcuts are the ones the user is looking for.
  const inAnnotator = useUi.getState().annotator !== null;
  const q = query.trim().toLowerCase();

  const sections = useMemo(() => {
    const ordered = inAnnotator
      ? [...SECTIONS].sort((a, b) => Number(b.id === 'annotator') - Number(a.id === 'annotator'))
      : SECTIONS;
    return ordered
      .map((s) => ({ ...s, items: q ? s.items.filter((i) => matches(i, s, q)) : s.items }))
      .filter((s) => s.items.length);
  }, [q, inAnnotator]);

  return (
    <>
      <div className="dialog-head shortcuts-head">
        <Dialog.Title>Keyboard shortcuts</Dialog.Title>
        <Dialog.Close className="icon-btn" aria-label="Close">
          <X size={16} />
        </Dialog.Close>
      </div>
      <label className="shortcuts-search">
        <Search size={15} aria-hidden />
        <input
          autoFocus
          type="search"
          placeholder="Search shortcuts"
          aria-label="Search shortcuts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="shortcuts-body" tabIndex={0} role="region" aria-label="Keyboard shortcuts list">
        {sections.length === 0 ? (
          <p className="shortcuts-empty">No shortcuts match “{query.trim()}”.</p>
        ) : (
          <div className="shortcut-sections">
            {sections.map((s) => (
              <section key={s.id} className="shortcut-section" aria-labelledby={`sc-${s.id}`}>
                <h3 id={`sc-${s.id}`}>
                  {s.title}
                  {s.context && <span className="shortcut-context">{s.context}</span>}
                </h3>
                <ul>
                  {s.items.map((item) => (
                    <li key={item.label} className="shortcut-row">
                      <span className="shortcut-label">
                        {item.label}
                        {item.hint && <span className="shortcut-hint">{item.hint}</span>}
                      </span>
                      <span className="shortcut-keys">
                        {item.type !== undefined ? (
                          <>
                            <code className="shortcut-md">{item.type}</code>
                            {item.then && <Keys combo={item.then} />}
                          </>
                        ) : (
                          <KeyAlternatives combos={item.keys ?? []} />
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
      <footer className="shortcuts-foot">
        Open this anytime with <KeyAlternatives combos={SHORTCUTS.shortcuts} />
      </footer>
    </>
  );
}
