import './vueFlags.ts';
import { useEffect, useRef, useState } from 'react';
import type { DocumentDto } from '@truppermd/shared';
import { useUi } from '../state/store.ts';
import { FindBar } from './FindBar.tsx';
import { EditorSession, type BannerState } from './session.ts';
import './editor.css';

function timeLabel(ms: number) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function Banner({ banner, session }: { banner: NonNullable<BannerState>; session: EditorSession }) {
  switch (banner.kind) {
    case 'recovered':
      return (
        <div className="banner ink-banner" role="status" data-testid="banner-recovered">
          <span className="banner-text">
            Unsaved changes from {timeLabel(banner.draft.updatedAt)} were recovered
            {banner.stale && ' — the document has changed since; the current version is kept in history'}
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void session.keepRecovered()}>
            Keep recovered
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => session.discardRecovered()}>
            Discard
          </button>
        </div>
      );
    case 'conflict':
      return (
        <div className="banner ink-banner" role="alert" data-testid="banner-conflict">
          <span className="banner-text">This document changed in another tab or window</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void session.loadLatest()}>
            Load latest
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void session.keepMine()}>
            Keep mine
          </button>
        </div>
      );
    case 'readonly':
      return (
        <div className="banner info ink-banner" role="status" data-testid="banner-readonly">
          <span className="banner-text">Open in another tab — editing is paused here</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => session.editHere()}>
            Edit here
          </button>
        </div>
      );
  }
}

/**
 * Single-surface WYSIWYG markdown editor (Milkdown Crepe). The document lives in ProseMirror;
 * React only renders chrome (banners). See session.ts for the save / draft / multi-tab logic.
 */
export function Editor({ doc }: { doc: DocumentDto }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<EditorSession | null>(null);
  const [banner, setBanner] = useState<BannerState>(null);
  const viewMode = useUi((s) => s.viewMode);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    useUi.getState().setViewMode('edit');
    const s = new EditorSession(doc, host, setBanner);
    setSession(s);
    void s.start().catch((e: unknown) => console.error('[editor] failed to start', e));
    return () => {
      s.destroy();
      setBanner(null);
    };
    // The editor owns the document after mount; later `doc` props (title/rev refreshes) are ignored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  useEffect(() => {
    session?.setViewMode(viewMode);
  }, [session, viewMode]);

  return (
    <div className="ink-editor">
      <FindBar />
      {banner && session && <Banner banner={banner} session={session} />}
      <div ref={hostRef} className="ink-editor-host" />
    </div>
  );
}
