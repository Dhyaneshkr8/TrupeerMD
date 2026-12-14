import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import type { ImageDto } from '@truppermd/shared';
import { api, ApiError } from '../api/client.ts';
import { setImage } from '../api/queryClient.ts';
import { Button } from '../ui/Button.tsx';
import { createAnnotatorStore, editsKey, StoreContext, useA, useAnnotatorStore, type AnnotatorStore } from './store.ts';
import { Stage, zoomAt } from './Stage.tsx';
import { CropBar, TOOL_KEYS, Toolbar } from './Toolbar.tsx';
import { fontsReady } from './text.ts';
import './annotator.css';

type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; dto: ImageDto; store: AnnotatorStore };

/**
 * Full-viewport screenshot annotator. Edits are data (ImageEdits v2, original-pixel coordinates),
 * rendered with the same overlay renderer the document and the PDF use.
 */
export default function Annotator(props: { imageId: string; originRect?: DOMRect | null; onClose: () => void }) {
  const { imageId, onClose } = props;
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ kind: 'loading' });
    (async () => {
      try {
        const [dto] = await Promise.all([api.getImage(imageId), fontsReady()]);
        const img = new Image();
        img.decoding = 'async';
        img.src = api.originalUrl(imageId);
        await img.decode();
        if (cancelled) return;
        setImage(dto);
        setLoad({ kind: 'ready', dto, store: createAnnotatorStore(imageId, dto.width, dto.height, dto.edits) });
      } catch (e) {
        if (!cancelled) setLoad({ kind: 'error', message: e instanceof ApiError ? e.message : 'The original image could not be loaded.' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [imageId, attempt]);

  return (
    <Dialog.Root open onOpenChange={(o) => !o && load.kind !== 'ready' && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="ann-backdrop" />
        <Dialog.Content
          className="ann-root"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (load.kind === 'ready') e.preventDefault();
          }}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <Dialog.Title className="sr-only">Edit screenshot</Dialog.Title>
          {load.kind === 'ready' ? (
            <StoreContext.Provider value={load.store}>
              <Editor dto={load.dto} originRect={props.originRect ?? null} onClose={onClose} />
            </StoreContext.Provider>
          ) : (
            <div className="ann-state">
              {load.kind === 'loading' ? (
                <>
                  <Loader2 className="spin" size={22} aria-hidden="true" />
                  <p role="status">Loading screenshot…</p>
                  <Button variant="secondary" size="sm" onClick={onClose}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <p role="alert">
                    <strong>Couldn't open this screenshot.</strong> {load.message}
                  </p>
                  <div className="dialog-actions">
                    <Button variant="secondary" size="sm" onClick={onClose}>
                      Close
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                      Retry
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Confirm = null | 'discard' | 'revert' | 'conflict';

function Editor({ dto, originRect, onClose }: { dto: ImageDto; originRect: DOMRect | null; onClose: () => void }) {
  const store = useAnnotatorStore();
  const { actions } = store;
  const rootRef = useRef<HTMLDivElement>(null);
  const baseRev = useRef(dto.rev);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false); // ⌘Enter bypasses the disabled Apply button; guard synchronously
  const [confirm, setConfirm] = useState<Confirm>(null);
  const present = useA((s) => s.hist.present);
  const savedKey = useA((s) => s.savedKey);
  const dirty = useMemo(() => editsKey(present) !== savedKey, [present, savedKey]);
  const hasRedactions = useA((s) => s.hist.present.annotations.some((a) => a.type === 'redact'));
  const [previewEnabled, setPreviewEnabled] = useState(false);
  useEffect(() => {
    if (hasRedactions) setPreviewEnabled(true);
  }, [hasRedactions]);

  // Open animation from the image block (150 ms; skipped for reduced motion). The rect is captured
  // once, so a parent re-rendering with a fresh DOMRect never replays it.
  const origin = useRef(originRect);
  useEffect(() => {
    const originRect = origin.current;
    if (!originRect || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const el = rootRef.current?.querySelector<HTMLElement>('.ann-stage');
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const { tx, ty } = store.getState().view;
        const sx = originRect.width / r.width;
        const sy = originRect.height / r.height;
        el.animate(
          [
            { transform: `translate(${tx + originRect.left - r.left}px, ${ty + originRect.top - r.top}px) scale(${sx}, ${sy})` },
            { transform: `translate(${tx}px, ${ty}px)` },
          ],
          { duration: 150, easing: 'cubic-bezier(.4,0,.2,1)' },
        );
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [store]);

  const apply = useCallback(
    async (force = false) => {
      const s0 = store.getState();
      if (s0.editing) actions.commitText();
      if (store.getState().crop) {
        actions.applyCrop();
        actions.setTool('select');
      }
      const edits = store.getState().hist.present;
      if (!force && !actions.isDirty()) {
        onClose();
        return;
      }
      if (savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      try {
        const saved = await api.saveEdits(dto.id, edits, baseRev.current, force);
        baseRev.current = saved.rev;
        setImage(saved);
        actions.markSaved(saved.edits);
        toast.success('Screenshot updated');
        // Edits made while the request was in flight are not on the server: keep the editor open.
        if (store.getState().hist.present === edits || !actions.isDirty()) onClose();
        else toast.message('Saved. You have newer changes — apply again to keep them.');
      } catch (e) {
        if (e instanceof ApiError && e.isConflict) setConfirm('conflict');
        else toast.error(`Couldn't save the screenshot: ${(e as Error).message}`);
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [actions, dto.id, onClose, store],
  );

  const reloadTheirs = async () => {
    try {
      const fresh = await api.getImage(dto.id);
      baseRev.current = fresh.rev;
      setImage(fresh);
      actions.resetTo(fresh.edits);
      setConfirm(null);
    } catch (e) {
      toast.error(`Couldn't reload: ${(e as Error).message}`);
    }
  };

  const cancel = useCallback(() => {
    const s = store.getState();
    if (s.editing) actions.commitText();
    if (actions.isDirty()) setConfirm('discard');
    else onClose();
  }, [actions, onClose, store]);

  // Release Space-pan when the window loses focus.
  useEffect(() => {
    const blur = () => store.setState({ spaceDown: false });
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [store]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (confirm) return;
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && (target as HTMLInputElement).type !== 'color') || target.isContentEditable) return;
    const s = store.getState();
    const m = e.metaKey || e.ctrlKey;
    const onButton = tag === 'BUTTON' || tag === 'INPUT';
    const key = e.key;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    if (m) {
      const lower = key.toLowerCase();
      if (key === 'Enter') return done(), void apply();
      if (lower === 'z') return done(), e.shiftKey ? actions.redo() : actions.undo();
      if (lower === 'y') return done(), actions.redo();
      if (key === '=' || key === '+') return done(), zoomAt(store, s.view.scale * 1.25);
      if (key === '-' || key === '_') return done(), zoomAt(store, s.view.scale / 1.25);
      if (key === '0') return done(), actions.setView({ fit: true });
      if (lower === 'd') return done(), actions.duplicateSelected();
      if (lower === 'a' && !s.crop) return done(), actions.selectAll();
      if (lower === 'c' && !s.crop && s.selectedId) {
        done();
        const n = actions.copySelected();
        if (n) toast.success(n === 1 ? 'Annotation copied' : `${n} annotations copied`);
        return;
      }
      if (lower === 'x' && !s.crop && s.selectedId) return done(), void actions.cutSelected();
      if (lower === 'v' && !s.crop) return done(), void actions.paste();
      if (e.code === 'BracketRight') return done(), actions.zOrder(e.shiftKey ? 'front' : 'forward');
      if (e.code === 'BracketLeft') return done(), actions.zOrder(e.shiftKey ? 'back' : 'backward');
      return;
    }
    if (e.altKey) return;

    if (key === 'Escape') {
      done();
      actions.abortGesture();
      if (s.crop) actions.cancelCrop();
      else if (s.selectedId) actions.select(null);
      else cancel();
      return;
    }
    if (key === 'Enter' && !onButton) {
      if (s.crop) {
        done();
        actions.applyCrop();
        actions.setTool('select');
        return;
      }
      const sel = s.hist.present.annotations.find((a) => a.id === s.selectedId);
      if (sel?.type === 'text') {
        done();
        actions.startText(sel.id, false, sel);
      }
      return;
    }
    if ((key === 'Delete' || key === 'Backspace') && s.selectedId) return done(), actions.deleteSelected();
    if (key.startsWith('Arrow') && s.selectedId && !s.crop) {
      const d = e.shiftKey ? 10 : 1;
      const dx = key === 'ArrowLeft' ? -d : key === 'ArrowRight' ? d : 0;
      const dy = key === 'ArrowUp' ? -d : key === 'ArrowDown' ? d : 0;
      return done(), actions.nudge(dx, dy);
    }
    if (/^[1-6]$/.test(key)) return done(), actions.setSize(Number(key));
    if (key === ' ' && !onButton) {
      done();
      if (!s.spaceDown) store.setState({ spaceDown: true });
      return;
    }
    const tool = TOOL_KEYS[key.toLowerCase()];
    if (tool && !e.shiftKey) return done(), actions.setTool(tool);
  };

  // Native listeners on the dialog element: portaled menus / nested dialogs are outside it in the
  // DOM, so their keystrokes never reach the canvas shortcuts.
  const keyRef = useRef(onKeyDown);
  keyRef.current = onKeyDown;
  useEffect(() => {
    const host = rootRef.current?.closest<HTMLElement>('.ann-root');
    if (!host) return;
    // Focus can fall back to <body> (e.g. a focused button becomes disabled); accept that too.
    const mine = (e: Event) => host.contains(e.target as Node) || e.target === document.body;
    const down = (e: KeyboardEvent) => mine(e) && keyRef.current(e);
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') store.setState({ spaceDown: false });
    };
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    rootRef.current?.querySelector<HTMLElement>('.ann-viewport')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up);
    };
  }, [store]);

  return (
    <div ref={rootRef} className="ann-editor">
      <header className="ann-top">
        <Toolbar dirty={dirty} saving={saving} onApply={() => void apply()} onCancel={cancel} onRevert={() => setConfirm('revert')} />
        <CropBar />
      </header>
      <Stage originalUrl={api.originalUrl(dto.id)} previewEnabled={previewEnabled} />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard changes?"
        body="Your edits to this screenshot haven't been applied."
        onCancel={() => setConfirm(null)}
        actions={[
          { label: 'Keep editing', variant: 'secondary', safe: true, onClick: () => setConfirm(null) },
          { label: 'Discard', variant: 'danger', onClick: () => (setConfirm(null), onClose()) },
        ]}
      />
      <ConfirmDialog
        open={confirm === 'revert'}
        title="Revert to original?"
        body="This removes every annotation, redaction and the crop. You can still undo before applying."
        onCancel={() => setConfirm(null)}
        actions={[
          { label: 'Cancel', variant: 'secondary', safe: true, onClick: () => setConfirm(null) },
          { label: 'Revert', variant: 'danger', onClick: () => (actions.revertAll(), setConfirm(null)) },
        ]}
      />
      <ConfirmDialog
        open={confirm === 'conflict'}
        title="Edited in another window"
        body="This screenshot was changed somewhere else since you opened it. Load that version (your changes here are discarded), or overwrite it with yours as a new revision."
        onCancel={() => setConfirm(null)}
        actions={[
          { label: 'Cancel', variant: 'ghost', safe: true, onClick: () => setConfirm(null) },
          { label: 'Reload theirs', variant: 'secondary', onClick: () => void reloadTheirs() },
          { label: 'Overwrite', variant: 'primary', onClick: () => (setConfirm(null), void apply(true)) },
        ]}
      />
    </div>
  );
}

function ConfirmDialog(props: {
  open: boolean;
  title: string;
  body: string;
  onCancel(): void;
  /** `safe` marks the non-destructive default that receives focus (Enter must never destroy work). */
  actions: { label: string; variant: 'primary' | 'secondary' | 'danger' | 'ghost'; safe?: boolean; onClick(): void }[];
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={(o) => !o && props.onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay ann-confirm-overlay" />
        <Dialog.Content className="dialog ann-confirm" role="alertdialog">
          <div className="dialog-head">
            <Dialog.Title>{props.title}</Dialog.Title>
          </div>
          <Dialog.Description>{props.body}</Dialog.Description>
          <div className="dialog-actions">
            {props.actions.map((a) => (
              <Button key={a.label} variant={a.variant} size="md" onClick={a.onClick} autoFocus={a.safe}>
                {a.label}
              </Button>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
