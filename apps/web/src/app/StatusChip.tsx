import { useEffect, useState } from 'react';
import { useUi } from '../state/store.ts';

function ago(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

/** Calm, always-truthful save status (Notion/Google Docs pattern). */
export function StatusChip() {
  const s = useUi((st) => st.saveStatus);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  let label: string;
  /** What assistive tech hears: no relative time, so the 15 s refresh doesn't re-announce the chip. */
  let spoken: string | null = null;
  let tone = 'neutral';
  switch (s.kind) {
    case 'saved':
      label = `Saved ${ago(s.at)}`;
      spoken = 'Saved';
      break;
    case 'dirty':
      label = 'Edited';
      break;
    case 'saving':
      label = 'Saving…';
      break;
    case 'offline':
      label = 'Offline — changes kept on this device';
      tone = 'caution';
      break;
    case 'error':
      label = `Not saved — ${s.message}`;
      tone = 'error';
      break;
    case 'conflict':
      label = 'Changed in another tab';
      tone = 'caution';
      break;
    case 'readonly':
      label = 'Read-only (open in another tab)';
      tone = 'caution';
      break;
  }
  return (
    <span className={`status-chip tone-${tone}`} data-testid="save-status" data-kind={s.kind}>
      <span className="dot" aria-hidden="true" />
      <span aria-hidden="true">{label}</span>
      <span className="sr-only" role="status" aria-live="polite">
        {spoken ?? label}
      </span>
    </span>
  );
}
