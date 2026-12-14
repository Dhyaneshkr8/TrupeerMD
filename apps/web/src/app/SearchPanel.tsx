import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FileText, Search, X } from 'lucide-react';
import { api } from '../api/client.ts';
import { useUi } from '../state/store.ts';
import { navigate } from './router.ts';

const DEBOUNCE_MS = 180;
/** Last focus request this module has honoured (survives panel unmounts). */
let handledFocus = useUi.getState().searchFocus;

/** Search across every document's title and text. Clicking a result opens it with the term found. */
export function SearchPanel({ activeId }: { activeId: string | null }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusNonce = useUi((s) => s.searchFocus);

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  // Focus the box when asked to (⌘⇧F, or clicking the Search tab) — not when the panel is merely
  // re-mounted by keyboard tab roving, which must keep focus on the tab strip.
  useEffect(() => {
    if (focusNonce === handledFocus) return;
    handledFocus = focusNonce;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  const q = useQuery({
    queryKey: ['search', query],
    queryFn: ({ signal }) => api.search(query, signal),
    enabled: query.length > 0,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
  });
  const results = query ? (q.data?.results ?? []) : [];

  const open = (id: string) => {
    useUi.getState().openFind(query);
    navigate(`/d/${id}`);
    // On a narrow screen the drawer gets out of the way once something is opened.
    useUi.getState().setSidebarOpen(false);
  };

  const move = (dir: 1 | -1) => {
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-result]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (dir === 1) (items[i + 1] ?? items[0])?.focus();
    else if (i <= 0) inputRef.current?.focus();
    else items[i - 1]?.focus();
  };

  return (
    <div className="search-panel" data-testid="search-panel" role="search" aria-label="Search documents">
      <div className="search-box">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(1);
            } else if (e.key === 'Escape' && text) {
              // First Escape clears the box; only an empty box lets Escape close the drawer.
              e.stopPropagation();
              setText('');
            }
          }}
          placeholder="Search all documents"
          aria-label="Search all documents"
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          data-testid="search-input"
        />
        {text && (
          <button
            type="button"
            className="search-clear"
            aria-label="Clear search"
            onClick={() => {
              setText('');
              inputRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        )}
      </div>
      <div
        ref={listRef}
        className="search-results"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          }
        }}
      >
        <div className="search-status" role="status" aria-live="polite">
          {!query
            ? 'Type to search titles and text'
            : q.isError
              ? 'Search failed'
              : q.isFetching && !q.data
                ? 'Searching…'
                : results.length
                  ? `${results.length}${q.data?.truncated ? '+' : ''} document${results.length === 1 ? '' : 's'}`
                  : 'No results'}
        </div>
        {results.map((r) => (
          <a
            key={r.documentId}
            href={`/d/${r.documentId}`}
            data-result
            data-testid="search-result"
            className={`search-result${r.documentId === activeId ? ' is-active' : ''}`}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              open(r.documentId);
            }}
          >
            <span className="search-title">
              <FileText size={13} aria-hidden="true" />
              <span>{r.title || 'Untitled'}</span>
              {r.count > 0 && (
                <span className="search-count">
                  {r.count}
                  <span className="sr-only"> {r.count === 1 ? 'match' : 'matches'}</span>
                </span>
              )}
            </span>
            {r.snippets.map((s, i) => (
              <span key={i} className="search-snippet">
                {s.before}
                <mark>{s.match}</mark>
                {s.after}
              </span>
            ))}
          </a>
        ))}
      </div>
    </div>
  );
}
