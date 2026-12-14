import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Copy, Eye, RotateCcw, X } from 'lucide-react';
import type { VersionDto, VersionSummaryDto } from '@truppermd/shared';
import { Button, IconButton } from '../ui/Button.tsx';
import { isNarrow } from '../app/useDrawer.ts';
import { Block, type RenderCtx } from './MarkdownView.tsx';
import {
  absoluteTime,
  diffBlocks,
  fullTime,
  imageChanges,
  plainBlocks,
  plural,
  REASON_LABEL,
  type DiffBlock,
} from './model.ts';

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}
const sameRect = (a: Rect | null, b: Rect) =>
  !!a && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;

/** Track the document canvas rect so the preview covers it exactly without touching the editor DOM. */
function useCanvasRect(): CSSProperties {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    const el = document.getElementById('doc-canvas');
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      const next = { top: r.top, left: r.left, width: r.width, height: r.height };
      // Same numbers => same state object => no re-render (scrolling used to re-render the whole preview).
      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };
    // Scrolls inside the preview itself never move the canvas; only ancestors/page scrolls can.
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.vp')) return;
      update();
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, []);
  if (!rect) return { position: 'fixed', inset: 0 };
  // Clamp to the viewport so the banner stays visible even if the canvas overflows the window.
  const top = Math.max(0, rect.top);
  const bottom = Math.min(window.innerHeight, rect.top + rect.height);
  return { position: 'fixed', top, left: rect.left, width: rect.width, height: Math.max(0, bottom - top) };
}

/** One diff block. Memoised: only blocks whose own inputs changed re-render when the panel does. */
const PreviewBlock = memo(function PreviewBlock({
  block,
  imageChanges: changes,
  beforeImages,
}: {
  block: DiffBlock;
  imageChanges: Record<string, string[]> | undefined;
  beforeImages: DiffBlock['images'] | undefined;
}) {
  const ctx = useMemo<RenderCtx>(
    () =>
      block.kind === 'removed'
        ? { images: block.images }
        : { images: block.images, imageChanges: changes, beforeImages },
    [block, changes, beforeImages],
  );
  return (
    <div data-block={block.key} className={`vb vb-${block.kind}`}>
      {block.kind === 'removed' ? (
        <div className="vb-removed-inner">
          <Block node={block.node} ctx={ctx} />
        </div>
      ) : (
        <Block node={block.node} ctx={ctx} />
      )}
    </div>
  );
});

export function VersionPreview(props: {
  summary: VersionSummaryDto;
  version: VersionDto | undefined;
  previous: VersionDto | undefined;
  hasPrevious: boolean;
  loading: boolean;
  error: Error | null;
  showChanges: boolean;
  onToggleChanges(v: boolean): void;
  onRestore(): void;
  onCopy(): void;
  onBack(): void;
  /** The list is filtered to named versions, so "previous" means the previous named one. */
  namedOnly?: boolean;
  busy: boolean;
}) {
  const { summary, version, previous, showChanges } = props;
  const style = useCanvasRect();
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // On narrow screens the history panel slides away behind the preview (display: hidden), taking the
  // focused row with it: move focus into the preview so keyboard users aren't dropped on <body>.
  useEffect(() => {
    if (isNarrow()) root.current?.focus({ preventScroll: true });
  }, []);
  const diffOn = showChanges && !!previous;

  const blocks: DiffBlock[] = useMemo(() => {
    if (!version) return [];
    return diffOn ? diffBlocks(previous!, version) : plainBlocks(version);
  }, [version, previous, diffOn]);
  const imgChanges = useMemo(
    () => (diffOn && version ? imageChanges(previous!.images, version.images) : {}),
    [diffOn, version, previous],
  );

  // Change navigation: runs of consecutive changed blocks count as one change.
  const changeStarts = useMemo(() => {
    const out: string[] = [];
    blocks.forEach((b, i) => {
      const changed = b.kind !== 'same' || blockHasImageChange(b, imgChanges);
      const prevChanged = i > 0 && (blocks[i - 1]!.kind !== 'same' || blockHasImageChange(blocks[i - 1]!, imgChanges));
      if (changed && !prevChanged) out.push(b.key);
    });
    return out;
  }, [blocks, imgChanges]);
  const [cursor, setCursor] = useState(-1);
  useEffect(() => setCursor(-1), [summary.id, diffOn]);
  const goto = (i: number) => {
    const key = changeStarts[i];
    if (!key) return;
    setCursor(i);
    scroller.current?.querySelector(`[data-block="${key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [summary.id]);

  const added = blocks.filter((b) => b.kind === 'added').length;
  const removed = blocks.filter((b) => b.kind === 'removed').length;
  const nImg = Object.keys(imgChanges).length;

  return createPortal(
    <div
      className="vp"
      ref={root}
      tabIndex={-1}
      style={style}
      role="region"
      aria-label="Version preview"
      data-testid="version-preview"
    >
      <div className="vp-banner">
        <Eye size={16} className="vp-banner-icon" />
        <div className="vp-banner-text" title={fullTime(summary.createdAt)}>
          <strong>{summary.label || absoluteTime(summary.createdAt)}</strong>
          <span className="vp-banner-sub">
            {summary.label ? `${absoluteTime(summary.createdAt)} · ` : ''}
            {REASON_LABEL[summary.reason]} · read-only
          </span>
        </div>
        <label
          className={`vp-toggle${!props.hasPrevious ? ' is-disabled' : ''}`}
          title={
            props.hasPrevious
              ? props.namedOnly
                ? 'Compare with the previous named version'
                : 'Compare with the previous version'
              : 'This is the oldest version'
          }
        >
          <input
            type="checkbox"
            checked={showChanges && props.hasPrevious}
            disabled={!props.hasPrevious}
            onChange={(e) => props.onToggleChanges(e.target.checked)}
          />
          Show changes
        </label>
        <Button
          variant="primary"
          size="sm"
          icon={<RotateCcw size={14} />}
          onClick={props.onRestore}
          disabled={props.busy || !version}
        >
          Restore this version
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<Copy size={14} />}
          onClick={props.onCopy}
          disabled={props.busy || !version}
        >
          Make a copy
        </Button>
        <IconButton label="Back to editing" shortcut="Esc" onClick={props.onBack}>
          <X size={16} />
        </IconButton>
      </div>
      {diffOn && version && (
        <div className="vp-diffbar" aria-live="polite">
          {added + removed + nImg === 0 ? (
            <span>No content changes from the previous version</span>
          ) : (
            <>
              {added > 0 && <span className="vp-chip add">+{plural(added, 'block')}</span>}
              {removed > 0 && <span className="vp-chip rem">−{plural(removed, 'block')}</span>}
              {nImg > 0 && <span className="vp-chip img">{plural(nImg, 'image')} edited</span>}
              <span className="vp-diffbar-spacer" />
              <span className="vp-diffbar-count">
                {cursor >= 0 ? `${cursor + 1} / ` : ''}
                {plural(changeStarts.length, 'change')}
              </span>
              <IconButton
                label="Previous change"
                onClick={() => goto(cursor <= 0 ? changeStarts.length - 1 : cursor - 1)}
              >
                <ArrowUp size={15} />
              </IconButton>
              <IconButton label="Next change" onClick={() => goto(cursor >= changeStarts.length - 1 ? 0 : cursor + 1)}>
                <ArrowDown size={15} />
              </IconButton>
            </>
          )}
        </div>
      )}
      <div className="vp-scroll" ref={scroller}>
        <div className="sheet vp-sheet">
          {props.error ? (
            <div className="vp-state">Couldn’t load this version: {props.error.message}</div>
          ) : !version || props.loading ? (
            <div className="sheet-loading" />
          ) : (
            <div className="doc-content">
              {blocks.map((b) => (
                <PreviewBlock
                  key={b.key}
                  block={b}
                  imageChanges={diffOn ? imgChanges : undefined}
                  beforeImages={previous?.images}
                />
              ))}
              {blocks.length === 0 && <p className="vp-empty">This version is empty.</p>}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function blockHasImageChange(b: DiffBlock, changes: Record<string, string[]>) {
  if (b.kind !== 'same' || !Object.keys(changes).length) return false;
  const s = JSON.stringify(b.node);
  return Object.keys(changes).some((id) => s.includes(id));
}
