import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useUi } from '../state/store.ts';
import type { FindSummary } from './find.ts';

/** Find in the open document (⌘F). Enter / ⇧Enter step through matches, Esc closes. */
export function FindBar() {
  const open = useUi((s) => s.find.open);
  const nonce = useUi((s) => s.find.nonce);
  const initial = useUi((s) => s.find.query);
  const bridge = useUi((s) => s.editor);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initial);
  const [summary, setSummary] = useState<FindSummary>({ query: '', count: 0, index: -1 });
  const find = bridge?.find;

  // (Re)open: take the requested query, focus and select the box.
  useEffect(() => {
    if (!open) return;
    setQuery(initial);
    find?.set(initial); // apply now (re-applies when the same query is requested again)
    const el = inputRef.current;
    el?.focus();
    el?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nonce]);

  // Keep the editor's highlights in step with the box — also after switching documents.
  useEffect(() => {
    if (!find) return;
    const off = find.subscribe(setSummary);
    return () => {
      off();
      find.clear();
    };
  }, [find]);
  useEffect(() => {
    find?.set(open ? query : '');
  }, [find, open, query]);

  if (!open) return null;

  const close = (keepSelection: boolean) => {
    if (keepSelection) find?.selectActive();
    else bridge?.focus();
    useUi.getState().closeFind();
  };
  const status = !query ? '' : summary.count ? `${summary.index + 1} of ${summary.count}` : 'No results';

  return (
    <div className="ink-find-bar" role="search" aria-label="Find in document" data-testid="find-bar">
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) find?.prev();
            else find?.next();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(true);
          }
        }}
        placeholder="Find in document"
        aria-label="Find in document"
        spellCheck={false}
        autoComplete="off"
        data-testid="find-input"
      />
      <span className="ink-find-count" role="status" aria-live="polite" data-testid="find-count">
        {status}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="Previous match (Shift+Enter)"
        title="Previous match (⇧↵)"
        disabled={!summary.count}
        onClick={() => find?.prev()}
      >
        <ChevronUp size={15} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Next match (Enter)"
        title="Next match (↵)"
        disabled={!summary.count}
        onClick={() => find?.next()}
      >
        <ChevronDown size={15} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Close find (Escape)"
        title="Close (Esc)"
        onClick={() => close(false)}
      >
        <X size={15} />
      </button>
    </div>
  );
}
