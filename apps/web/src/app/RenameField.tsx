import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { DocumentDto } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys, queryClient } from '../api/queryClient.ts';

/**
 * Inline "file name" editor. Enter or blur saves, Esc cancels. Blank resets the name to the
 * document's first heading. The markdown itself is never touched.
 */
export function RenameField(props: { id: string; current: string; onDone(): void; className?: string }) {
  const { id, current, onDone } = props;
  const [value, setValue] = useState(current);
  const finished = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);

  // A closing menu's focus trap can pull focus back for a moment: keep claiming it until it sticks.
  useEffect(() => {
    let tries = 0;
    const claim = () => {
      const el = input.current;
      if (!el || finished.current) return;
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      if (document.activeElement !== el && ++tries < 10) timer = window.setTimeout(claim, 30);
    };
    let timer = window.setTimeout(claim, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const commit = async () => {
    if (finished.current) return;
    finished.current = true;
    const next = value.trim();
    if (next === current.trim()) return onDone();
    try {
      const dto = await api.renameDocument(id, next || null);
      queryClient.setQueryData<DocumentDto>(keys.document(id), (d) => (d ? { ...d, title: dto.title } : d));
      await queryClient.invalidateQueries({ queryKey: keys.documents });
      if (!next) toast(`Name reset to “${dto.title}”`, { description: 'It follows the first heading again.' });
    } catch (e) {
      toast.error(`Could not rename: ${(e as Error).message}`);
    }
    onDone();
  };

  return (
    <input
      ref={input}
      className={`rename-field${props.className ? ` ${props.className}` : ''}`}
      aria-label="Document name"
      data-testid="rename-field"
      value={value}
      maxLength={120}
      placeholder="Name (blank = first heading)"
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          void commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finished.current = true;
          onDone();
        }
      }}
      onBlur={() => void commit()}
    />
  );
}
