import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { nanoid } from 'nanoid';
import { useShallow } from 'zustand/react/shallow';
import {
  annotationElement,
  bounds,
  boxFromPoints,
  contrastInk,
  intersects,
  OVERLAY_FONT_FAMILY,
  stableStringify,
  TEXT_LAYOUT,
  textPadding,
  topmostAt,
  translate,
  type Box,
} from '@truppermd/annotations';
import { BLACKOUT_COLOR, STROKE_PRESETS, type Annotation, type RedactAnnotation, type TextAnnotation } from '@truppermd/shared';
import { renderEl } from '../components/ShotView.tsx';
import {
  clampBox,
  clampMove,
  HANDLE_CURSOR,
  HANDLES,
  enforceMin,
  handleAt,
  handlePoint,
  resizeBox,
  resizeBoxFit,
  snap45,
  squareFrom,
  tidy,
  withBox,
  type Handle,
  type Pt,
} from './geom.ts';
import { useRedactionPreview, type RedactionPreview } from './preview.ts';
import { nextStep, selectionIds, STEP_PRESETS, useA, useAnnotatorStore, viewRect, type AnnotatorState, type AnnotatorStore } from './store.ts';

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const FIT_MARGIN = 32;

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; tx0: number; ty0: number }
  | { kind: 'draw'; start: Pt; id: string; /** object under the pointer at press, selected by a plain click */ hitId: string | null }
  | { kind: 'move'; start: Pt; orig: Annotation; moved: boolean }
  | { kind: 'gmove'; start: Pt; origs: Annotation[]; moved: boolean }
  | { kind: 'marquee'; start: Pt; base: string[]; moved: boolean }
  | { kind: 'resize'; handle: Handle; orig: Annotation }
  | { kind: 'endpoint'; which: 1 | 2; orig: Extract<Annotation, { type: 'line' | 'arrow' }> }
  | { kind: 'step'; id: string }
  | { kind: 'crop-new'; start: Pt; orig: Box }
  | { kind: 'crop-move'; start: Pt; orig: Box }
  | { kind: 'crop-resize'; handle: Handle; orig: Box };

const isBoxType = (a: Annotation) => a.type === 'rect' || a.type === 'ellipse' || a.type === 'redact';
const isSeg = (a: Annotation): a is Extract<Annotation, { type: 'line' | 'arrow' }> => a.type === 'line' || a.type === 'arrow';

/** Displayed annotations: committed list with the live draft substituted (or appended). */
function mergeDraft(list: readonly Annotation[], d: Annotation | null, group: readonly Annotation[] | null = null): readonly Annotation[] {
  if (group) {
    const by = new Map(group.map((g) => [g.id, g]));
    return list.map((a) => by.get(a.id) ?? a);
  }
  if (!d) return list;
  let found = false;
  const out = list.map((a) => {
    if (a.id !== d.id) return a;
    found = true;
    return d;
  });
  if (!found) out.push(d);
  return out;
}

function useDisplayList(): readonly Annotation[] {
  const list = useA((s) => s.hist.present.annotations);
  const draft = useA((s) => s.draft);
  const group = useA((s) => s.groupDraft);
  return useMemo(() => mergeDraft(list, draft, group), [list, draft, group]);
}

function useViewRect(): Box {
  return useA(useShallow((s: AnnotatorState) => viewRect(s)));
}

export function zoomAt(store: AnnotatorStore, nextScale: number, cx?: number, cy?: number) {
  const s = store.getState();
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
  const ax = cx ?? s.viewport.w / 2;
  const ay = cy ?? s.viewport.h / 2;
  const f = scale / s.view.scale;
  store.actions.setView({ scale, tx: ax - (ax - s.view.tx) * f, ty: ay - (ay - s.view.ty) * f, fit: false });
}

export function fitScale(s: AnnotatorState): number {
  const v = viewRect(s);
  const aw = Math.max(50, s.viewport.w - FIT_MARGIN * 2);
  const ah = Math.max(50, s.viewport.h - FIT_MARGIN * 2);
  return Math.min(1, aw / v.w, ah / v.h);
}

// ---------------------------------------------------------------------------------------------

const AnnotationNode = memo(function AnnotationNode({ a, ghost }: { a: Annotation; ghost: boolean }) {
  const el = annotationElement(a);
  if (!el) return null;
  return (
    <g data-id={a.id} data-type={a.type} opacity={ghost ? 0.3 : undefined}>
      {renderEl(el, 0)}
    </g>
  );
});

function AnnotationsLayer() {
  const list = useDisplayList();
  const hiddenId = useA((s) => s.editing?.id ?? null);
  const crop = useA((s) => s.crop?.rect ?? null);
  return (
    <g className="ann-layer">
      {list.map((a) =>
        a.id === hiddenId || a.type === 'redact' ? null : <AnnotationNode key={a.id} a={a} ghost={!!crop && !intersects(a, crop)} />,
      )}
    </g>
  );
}

function RedactionRaster({ preview }: { preview: RedactionPreview | null }) {
  const clipId = useId().replace(/:/g, '');
  const list = useDisplayList();
  const imgW = useA((s) => s.imgW);
  const imgH = useA((s) => s.imgH);
  if (!preview) return null;
  const baked = list.filter((a): a is RedactAnnotation => a.type === 'redact' && preview.baked.has(stableStringify(a)));
  if (!baked.length) return null;
  return (
    <>
      <clipPath id={clipId}>
        {baked.map((r) => (
          <rect key={r.id} x={r.x} y={r.y} width={r.w} height={r.h} />
        ))}
      </clipPath>
      <image
        className="redact-preview"
        href={preview.url}
        x={0}
        y={0}
        width={imgW}
        height={imgH}
        preserveAspectRatio="none"
        clipPath={`url(#${clipId})`}
      />
    </>
  );
}

/** Instant CSS feedback for redactions the server raster doesn't include yet. */
function PendingRedactions({ preview }: { preview: RedactionPreview | null }) {
  const list = useDisplayList();
  const scale = useA((s) => s.view.scale);
  const v = useViewRect();
  const pending = list.filter(
    (a): a is RedactAnnotation => a.type === 'redact' && !(preview && preview.baked.has(stableStringify(a))),
  );
  return (
    <div className="stage-html" aria-hidden="true">
      {pending.map((r) => (
        <div
          key={r.id}
          className={`redact-pending mode-${r.mode}`}
          data-id={r.id}
          style={{
            left: (r.x - v.x) * scale,
            top: (r.y - v.y) * scale,
            width: r.w * scale,
            height: r.h * scale,
            ...(r.mode === 'blackout'
              ? { background: BLACKOUT_COLOR }
              : { backdropFilter: `blur(${(4 + r.strength * 4) * Math.max(0.5, scale)}px)` }),
          }}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function SelectionUi() {
  const ids = useA(useShallow((s: AnnotatorState) => (s.crop ? [] : selectionIds(s))));
  const list = useDisplayList();
  const editing = useA((s) => s.editing);
  const scale = useA((s) => s.view.scale);
  const marquee = useA((s) => s.marquee);
  const px = 1 / scale;
  const items = ids.map((id) => list.find((a) => a.id === id)).filter((a): a is Annotation => !!a);
  const mq = marquee && (
    <rect className="marquee" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} data-testid="marquee" />
  );
  if (!items.length || editing) return <g className="sel-ui">{mq}</g>;
  const pad = 4 * px;
  if (items.length > 1) {
    const bs = items.map(bounds);
    const x0 = Math.min(...bs.map((b) => b.x));
    const y0 = Math.min(...bs.map((b) => b.y));
    const x1 = Math.max(...bs.map((b) => b.x + b.w));
    const y1 = Math.max(...bs.map((b) => b.y + b.h));
    return (
      <g className="sel-ui" data-testid="multi-selection" data-count={items.length}>
        {bs.map((b, i) => (
          <rect key={items[i]!.id} className="sel-outline sel-member" x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} />
        ))}
        <rect className="sel-outline sel-group" x={x0 - pad * 2} y={y0 - pad * 2} width={x1 - x0 + pad * 4} height={y1 - y0 + pad * 4} />
        {mq}
      </g>
    );
  }
  const sel = items[0]!;
  const b = bounds(sel);
  if (isSeg(sel)) {
    return (
      <g className="sel-ui">
        {[
          [sel.x1, sel.y1],
          [sel.x2, sel.y2],
        ].map(([x, y], i) => (
          <circle key={i} className="handle" cx={x} cy={y} r={6 * px} />
        ))}
        {mq}
      </g>
    );
  }
  return (
    <g className="sel-ui">
      <rect className="sel-outline" x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} />
      {isBoxType(sel) &&
        HANDLES.map((h) => {
          const p = handlePoint(b, h);
          return <rect key={h} className="handle" x={p.x - 5 * px} y={p.y - 5 * px} width={10 * px} height={10 * px} rx={2 * px} />;
        })}
      {mq}
    </g>
  );
}

function CropUi() {
  const crop = useA((s) => s.crop);
  const imgW = useA((s) => s.imgW);
  const imgH = useA((s) => s.imgH);
  const scale = useA((s) => s.view.scale);
  if (!crop) return null;
  const r = crop.rect;
  const px = 1 / scale;
  const label = `${Math.round(r.w)} × ${Math.round(r.h)}`;
  const fs = 12 * px;
  const lw = (label.length * 7.2 + 14) * px;
  const ly = r.y > 28 * px ? r.y - 24 * px : r.y + 6 * px;
  return (
    <g className="crop-ui">
      <path className="crop-dim" fillRule="evenodd" d={`M0 0H${imgW}V${imgH}H0Z M${r.x} ${r.y}v${r.h}h${r.w}v${-r.h}Z`} />
      <rect className="crop-frame" x={r.x} y={r.y} width={r.w} height={r.h} />
      {[1, 2].map((i) => (
        <g key={i} className="crop-thirds">
          <line x1={r.x + (r.w * i) / 3} y1={r.y} x2={r.x + (r.w * i) / 3} y2={r.y + r.h} />
          <line x1={r.x} y1={r.y + (r.h * i) / 3} x2={r.x + r.w} y2={r.y + (r.h * i) / 3} />
        </g>
      ))}
      {HANDLES.map((h) => {
        const p = handlePoint(r, h);
        const long = h.length === 2 ? 10 : 14;
        const w = (h === 'n' || h === 's' ? long : h.length === 2 ? 10 : 5) * px;
        const hh = (h === 'e' || h === 'w' ? long : h.length === 2 ? 10 : 5) * px;
        return <rect key={h} className="crop-handle" x={p.x - w / 2} y={p.y - hh / 2} width={w} height={hh} rx={1.5 * px} />;
      })}
      <g className="crop-readout" data-testid="crop-readout">
        <rect x={r.x + 6 * px} y={ly} width={lw} height={18 * px} rx={4 * px} />
        <text x={r.x + 13 * px} y={ly + 13 * px} fontSize={fs}>
          {label}
        </text>
      </g>
    </g>
  );
}

// ---------------------------------------------------------------------------------------------

function TextEditor({ onDone }: { onDone: () => void }) {
  const store = useAnnotatorStore();
  const editing = useA((s) => s.editing);
  const draft = useA((s) => (s.draft?.type === 'text' && s.draft.id === s.editing?.id ? s.draft : null));
  const scale = useA((s) => s.view.scale);
  const v = useViewRect();
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing?.id]);

  if (!editing || !draft) return null;
  const a: TextAnnotation = draft;
  const fs = a.fontSize * scale;
  const pad = textPadding(a) * scale;
  const boxed = a.style === 'box' || a.style === 'pill';
  const style: CSSProperties = {
    left: (a.x - v.x) * scale,
    top: (a.y - v.y) * scale,
    width: Math.max(a.w * scale + 4, fs * 0.8 + pad * 2),
    height: a.h * scale,
    fontFamily: OVERLAY_FONT_FAMILY,
    fontWeight: TEXT_LAYOUT.fontWeight,
    fontSize: fs,
    lineHeight: TEXT_LAYOUT.lineHeight,
    padding: pad,
    color: a.color,
    caretColor: a.color,
    background: boxed ? (a.background ?? '#FFFFFF') : 'transparent',
    borderRadius: boxed ? (a.style === 'pill' ? Math.min(a.h / 2, a.fontSize) * scale : a.fontSize * 0.18 * scale) : 0,
    ...(a.style === 'outline'
      ? ({ WebkitTextStroke: `${Math.max(1.5, a.fontSize * 0.14) * scale}px ${contrastInk(a.color)}`, paintOrder: 'stroke fill' } as CSSProperties)
      : {}),
  };
  const finish = () => {
    store.actions.commitText();
    onDone();
  };
  return (
    <div className="stage-editor">
      <textarea
        ref={ref}
        className="text-editor"
        aria-label="Annotation text"
        spellCheck={false}
        wrap="off"
        value={a.text}
        style={style}
        onChange={(e) => store.actions.updateText(e.target.value)}
        onBlur={() => store.getState().editing && store.actions.commitText()}
        onKeyDown={(e) => {
          // Escape and ⌘/Ctrl+Enter both finish (commit) the edit: an annotation is never lost by
          // leaving the editor; delete it (or undo) to discard.
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            e.stopPropagation();
            finish();
          }
          e.stopPropagation();
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function Stage({ originalUrl, previewEnabled }: { originalUrl: string; previewEnabled: boolean }) {
  const store = useAnnotatorStore();
  const viewportRef = useRef<HTMLDivElement>(null);
  const uiRef = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pending = useRef<{ x: number; y: number; shift: boolean } | null>(null);
  const raf = useRef(0);
  /** The pointer that owns the current gesture; others (a second finger) are ignored. */
  const activePointer = useRef<number | null>(null);
  const preview = useRedactionPreview(store, previewEnabled);

  const view = useA((s) => s.view);
  const viewport = useA((s) => s.viewport);
  const imgW = useA((s) => s.imgW);
  const imgH = useA((s) => s.imgH);
  const { x: vx, y: vy, w: vw, h: vh } = useViewRect();
  const spaceDown = useA((s) => s.spaceDown);
  const tool = useA((s) => s.tool);

  // Track viewport size.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => store.actions.setViewport(el.clientWidth, el.clientHeight));
    ro.observe(el);
    store.actions.setViewport(el.clientWidth, el.clientHeight);
    return () => ro.disconnect();
  }, [store]);

  // Fit (default) whenever the viewport or visible rect changes.
  useLayoutEffect(() => {
    if (!view.fit || !viewport.w) return;
    const s = store.getState();
    const scale = fitScale(s);
    store.actions.setView({ scale, tx: (viewport.w - vw * scale) / 2, ty: (viewport.h - vh * scale) / 2, fit: true });
  }, [view.fit, viewport.w, viewport.h, vw, vh, store]);

  // Wheel: pinch / ctrl+wheel zooms around the cursor, plain wheel pans.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = store.getState();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const f = Math.exp(-Math.max(-150, Math.min(150, e.deltaY * (e.deltaMode === 1 ? 16 : 1))) * 0.004);
        zoomAt(store, s.view.scale * f, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const m = e.deltaMode === 1 ? 16 : 1;
        store.actions.setView({ tx: s.view.tx - e.deltaX * m, ty: s.view.ty - e.deltaY * m, fit: false });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [store]);

  const toImage = useCallback((clientX: number, clientY: number): Pt => {
    const svg = uiRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return { x: 0, y: 0 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }, []);

  const hoverCursor = (p: Pt): string => {
    const s = store.getState();
    const px = 1 / s.view.scale;
    if (s.spaceDown) return 'grab';
    if (s.crop) {
      const h = handleAt(s.crop.rect, p, 9 * px);
      if (h) return HANDLE_CURSOR[h];
      const r = s.crop.rect;
      const full = r.w >= s.imgW - 1 && r.h >= s.imgH - 1;
      return !full && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h ? 'move' : 'crosshair';
    }
    const sel = selectionIds(s).length === 1 ? s.hist.present.annotations.find((a) => a.id === s.selectedId) : null;
    if (sel) {
      if (isSeg(sel)) {
        if (Math.hypot(p.x - sel.x1, p.y - sel.y1) <= 9 * px || Math.hypot(p.x - sel.x2, p.y - sel.y2) <= 9 * px) return 'crosshair';
      } else if (isBoxType(sel)) {
        const h = handleAt(bounds(sel), p, 9 * px);
        if (h) return HANDLE_CURSOR[h];
      }
    }
    const hit = topmostAt(s.hist.present.annotations, p.x, p.y, 6 * px);
    if (hit && s.tool === 'text' && hit.type === 'text') return 'text';
    if (hit && s.tool === 'select') return 'move';
    if (s.tool === 'select') return 'default';
    return s.tool === 'text' ? 'text' : 'crosshair';
  };

  /** Apply the latest pointer position to the active gesture (called at most once per frame). */
  const applyPointer = useCallback(() => {
    raf.current = 0;
    const g = gesture.current;
    const ev = pending.current;
    if (!g || !ev) return;
    const s = store.getState();
    const { actions } = store;
    if (g.kind === 'pan') {
      actions.setView({ tx: g.tx0 + ev.x - g.sx, ty: g.ty0 + ev.y - g.sy, fit: false });
      return;
    }
    const p = toImage(ev.x, ev.y);
    const snap = 8 / s.view.scale;
    switch (g.kind) {
      case 'draw': {
        const d = s.draft;
        if (!d) return;
        if (isSeg(d)) {
          const q = ev.shift ? snap45(g.start, p) : p;
          store.setState({ draft: { ...d, x2: q.x, y2: q.y } });
        } else if (isBoxType(d)) {
          const q = ev.shift ? squareFrom(g.start, p) : p;
          let b = boxFromPoints(g.start.x, g.start.y, q.x, q.y);
          if (d.type === 'redact') b = clampBox(b, s.imgW, s.imgH);
          store.setState({ draft: withBox(d, b) });
        }
        return;
      }
      case 'step': {
        const d = s.draft;
        if (d?.type === 'step') store.setState({ draft: { ...d, x: p.x, y: p.y } });
        return;
      }
      case 'move': {
        let dx = p.x - g.start.x;
        let dy = p.y - g.start.y;
        if (ev.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (!g.moved && Math.hypot(dx, dy) * s.view.scale < 2) return;
        g.moved = true;
        store.setState({ draft: translate(g.orig, dx, dy) });
        return;
      }
      case 'gmove': {
        let dx = p.x - g.start.x;
        let dy = p.y - g.start.y;
        if (ev.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (!g.moved && Math.hypot(dx, dy) * s.view.scale < 2) return;
        g.moved = true;
        store.setState({ groupDraft: g.origs.map((a) => translate(a, dx, dy)) });
        return;
      }
      case 'marquee': {
        // A plain click on empty canvas only deselects; the band starts after a few px of travel.
        if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) * s.view.scale < 3) return;
        g.moved = true;
        const r = boxFromPoints(g.start.x, g.start.y, p.x, p.y);
        const hits = s.hist.present.annotations.filter((a) => intersects(a, r)).map((a) => a.id);
        const ids = [...g.base.filter((id) => !hits.includes(id)), ...hits];
        store.setState({ marquee: r });
        actions.selectMany(ids);
        return;
      }
      case 'resize': {
        const ob = bounds(g.orig);
        let b = resizeBox(ob, g.handle, p, ev.shift && ob.h > 0 ? ob.w / ob.h : null);
        if (g.orig.type === 'redact') b = clampBox(b, s.imgW, s.imgH);
        b = enforceMin(b, ob, g.handle, Math.max(3, 4 / s.view.scale)); // never collapse to an unselectable sliver
        store.setState({ draft: withBox(g.orig, b) });
        return;
      }
      case 'endpoint': {
        const o = g.orig;
        const other = g.which === 1 ? { x: o.x2, y: o.y2 } : { x: o.x1, y: o.y1 };
        const q = ev.shift ? snap45(other, p) : p;
        store.setState({ draft: g.which === 1 ? { ...o, x1: q.x, y1: q.y } : { ...o, x2: q.x, y2: q.y } });
        return;
      }
      case 'crop-new':
      case 'crop-resize': {
        const ratio = actions.cropRatio(s.crop?.aspect ?? 'free') ?? (ev.shift && g.orig.h > 0 ? g.orig.w / g.orig.h : null);
        const from = g.kind === 'crop-new' ? { x: g.start.x, y: g.start.y, w: 0, h: 0 } : g.orig;
        const handle: Handle = g.kind === 'crop-new' ? 'se' : g.handle;
        // Locked ratio: scale back into the image so the ratio survives (clipping would break it).
        actions.setCropRect(
          ratio ? resizeBoxFit(from, handle, p, ratio, s.imgW, s.imgH) : clampBox(resizeBox(from, handle, p, null), s.imgW, s.imgH, snap),
        );
        return;
      }
      case 'crop-move': {
        const b = clampMove({ ...g.orig, x: g.orig.x + p.x - g.start.x, y: g.orig.y + p.y - g.start.y }, s.imgW, s.imgH);
        // Snap to edges when close.
        if (b.x < snap) b.x = 0;
        if (b.y < snap) b.y = 0;
        if (s.imgW - (b.x + b.w) < snap) b.x = s.imgW - b.w;
        if (s.imgH - (b.y + b.h) < snap) b.y = s.imgH - b.h;
        actions.setCropRect(b);
        return;
      }
    }
  }, [store, toImage]);

  /** Drop the in-progress gesture without committing anything. */
  const cancelGesture = useCallback(() => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = 0;
    const g = gesture.current;
    gesture.current = null;
    if (activePointer.current !== null) uiRef.current?.releasePointerCapture?.(activePointer.current);
    activePointer.current = null;
    if (!g) return;
    const s = store.getState();
    if (g.kind === 'crop-new' || g.kind === 'crop-move' || g.kind === 'crop-resize') store.actions.setCropRect(g.orig);
    if (s.draft || s.groupDraft || s.marquee) store.setState({ draft: s.editing ? s.draft : null, groupDraft: null, marquee: null });
  }, [store]);

  // Escape / delete / undo / redo (anything that touches the history or bumps the nonce) must not
  // let a half-finished drag commit afterwards (it would resurrect a deleted annotation).
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (gesture.current && (s.hist !== prev.hist || s.gestureNonce !== prev.gestureNonce)) cancelGesture();
      }),
    [store, cancelGesture],
  );
  useEffect(
    () => () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    },
    [],
  );

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.button !== 0 && e.button !== 1) || !e.isPrimary) return;
    const s = store.getState();
    const { actions } = store;
    e.preventDefault();
    if (s.editing) {
      // Click outside the text box commits the text session; don't start anything else.
      actions.commitText();
      viewportRef.current?.focus({ preventScroll: true });
      return;
    }
    viewportRef.current?.focus({ preventScroll: true });
    uiRef.current?.setPointerCapture(e.pointerId);
    activePointer.current = e.pointerId;
    pending.current = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
    if (s.spaceDown || e.button === 1) {
      gesture.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, tx0: s.view.tx, ty0: s.view.ty };
      return;
    }
    const p = toImage(e.clientX, e.clientY);
    const px = 1 / s.view.scale;
    const k = s.k;

    if (s.crop) {
      const r = s.crop.rect;
      const h = handleAt(r, p, 9 * px);
      if (h) gesture.current = { kind: 'crop-resize', handle: h, orig: { ...r } };
      else if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h && (r.w < s.imgW - 1 || r.h < s.imgH - 1))
        gesture.current = { kind: 'crop-move', start: p, orig: { ...r } };
      else gesture.current = { kind: 'crop-new', start: p, orig: { ...r } };
      return;
    }

    // 1. Handles of the current selection win.
    const selIds = selectionIds(s);
    const sel = selIds.length === 1 ? s.hist.present.annotations.find((a) => a.id === s.selectedId) : null;
    if (sel) {
      if (isSeg(sel)) {
        if (Math.hypot(p.x - sel.x1, p.y - sel.y1) <= 9 * px) {
          gesture.current = { kind: 'endpoint', which: 1, orig: sel };
          return;
        }
        if (Math.hypot(p.x - sel.x2, p.y - sel.y2) <= 9 * px) {
          gesture.current = { kind: 'endpoint', which: 2, orig: sel };
          return;
        }
      } else if (isBoxType(sel)) {
        const h = handleAt(bounds(sel), p, 9 * px);
        if (h) {
          gesture.current = { kind: 'resize', handle: h, orig: sel };
          return;
        }
      }
    }

    // 2. Select tool: hit an existing object → select + move. The text tool edits the text it hits.
    //    Every other tool draws, even on top of existing objects (a plain click on one selects it).
    const hit = topmostAt(s.hist.present.annotations, p.x, p.y, 6 * px);
    if (hit && s.tool === 'text' && hit.type === 'text') {
      actions.startText(hit.id, false, hit);
      gesture.current = null;
      activePointer.current = null;
      return;
    }
    if (hit && s.tool === 'select') {
      if (e.shiftKey) {
        // Shift-click toggles membership; a click that adds also starts dragging the whole group.
        actions.toggleSelect(hit.id);
        if (!selectionIds(store.getState()).includes(hit.id)) {
          gesture.current = null;
          activePointer.current = null;
          return;
        }
      } else if (!selIds.includes(hit.id)) {
        actions.select(hit.id);
      }
      const ids = new Set(selectionIds(store.getState()));
      const origs = store.getState().hist.present.annotations.filter((a) => ids.has(a.id));
      gesture.current =
        origs.length > 1
          ? { kind: 'gmove', start: p, origs, moved: false }
          : { kind: 'move', start: p, orig: hit, moved: false };
      return;
    }

    const st = s.tool;
    if (st === 'select') {
      // Empty canvas: rubber-band (shift keeps the current selection and adds to it).
      const base = e.shiftKey ? selIds : [];
      if (!e.shiftKey) actions.select(null);
      gesture.current = { kind: 'marquee', start: p, base, moved: false };
      return;
    }
    actions.select(null);
    const id = nanoid(10);
    if (st === 'text') {
      const t = actions.newText(p.x, p.y);
      const placed = { ...t, y: p.y - (t.fontSize * TEXT_LAYOUT.lineHeight) / 2 - textPadding(t) };
      actions.startText(placed.id, true, tidy(placed));
      gesture.current = null;
      activePointer.current = null;
      return;
    }
    if (st === 'step') {
      const ts = s.styles.step;
      store.setState({
        draft: { id, type: 'step', x: p.x, y: p.y, n: nextStep(s.hist.present.annotations), color: ts.color, size: STEP_PRESETS[ts.size - 1]! * k },
      });
      gesture.current = { kind: 'step', id };
      return;
    }
    let draft: Annotation;
    if (st === 'rect' || st === 'ellipse') {
      const ts = s.styles[st];
      draft = { id, type: st, x: p.x, y: p.y, w: 0, h: 0, stroke: ts.color, strokeWidth: STROKE_PRESETS[ts.size - 1]! * k, fill: s.fill ? ts.color : null };
    } else if (st === 'line' || st === 'arrow') {
      const ts = s.styles[st];
      const base = { id, x1: p.x, y1: p.y, x2: p.x, y2: p.y, stroke: ts.color, strokeWidth: STROKE_PRESETS[ts.size - 1]! * k };
      draft = st === 'arrow' ? { ...base, type: 'arrow', head: s.arrowHead } : { ...base, type: 'line' };
    } else {
      draft = { id, type: 'redact', x: p.x, y: p.y, w: 0, h: 0, mode: s.redactMode, strength: s.redactStrength };
    }
    store.setState({ draft });
    gesture.current = { kind: 'draw', start: p, id, hitId: hit?.id ?? null };
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (gesture.current && e.pointerId !== activePointer.current) return;
    pending.current = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
    if (!gesture.current) {
      const el = uiRef.current;
      if (el) el.style.cursor = hoverCursor(toImage(e.clientX, e.clientY));
      return;
    }
    if (!raf.current) raf.current = requestAnimationFrame(applyPointer);
  };

  const finish = (e: React.PointerEvent<SVGSVGElement>, cancelled = false) => {
    const g = gesture.current;
    if (!g || e.pointerId !== activePointer.current) return;
    if (raf.current) {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    }
    if (!cancelled) {
      pending.current = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
      applyPointer();
    }
    gesture.current = null;
    activePointer.current = null;
    uiRef.current?.releasePointerCapture?.(e.pointerId);
    const s = store.getState();
    const { actions } = store;
    const d = s.draft;
    const min = Math.max(3, 4 / s.view.scale);
    switch (g.kind) {
      case 'draw': {
        store.setState({ draft: null });
        if (!d || cancelled) return;
        const ok = isSeg(d) ? Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= min : isBoxType(d) ? (d as Box).w >= min && (d as Box).h >= min : true;
        if (ok) {
          actions.replaceAnnotation(tidy(d));
          actions.select(d.id);
        } else if (g.hitId) actions.select(g.hitId); // a click (no drag) on an object selects it
        return;
      }
      case 'step':
        store.setState({ draft: null });
        if (d && !cancelled) {
          actions.replaceAnnotation(tidy(d));
          actions.select(d.id);
        }
        return;
      case 'gmove': {
        const group = s.groupDraft;
        store.setState({ groupDraft: null });
        if (!group || cancelled || !g.moved) return;
        actions.commitGroup(group);
        return;
      }
      case 'marquee':
        store.setState({ marquee: null });
        return;
      case 'move':
      case 'resize':
      case 'endpoint': {
        store.setState({ draft: null });
        if (!d || cancelled || (g.kind === 'move' && !g.moved)) return;
        // One undo step per drag: pointer gestures never coalesce (only keyboard nudges do).
        if (stableStringify(d) !== stableStringify(g.orig)) actions.replaceAnnotation(tidy(d));
        return;
      }
      case 'crop-new':
      case 'crop-move':
      case 'crop-resize': {
        const r = s.crop?.rect;
        if (cancelled || !r || r.w < min * 2 || r.h < min * 2) actions.setCropRect(g.orig);
        return;
      }
      case 'pan':
        return;
    }
  };

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const s = store.getState();
    if (s.crop || s.editing) return;
    const p = toImage(e.clientX, e.clientY);
    const hit = topmostAt(s.hist.present.annotations, p.x, p.y, 6 / s.view.scale);
    if (hit?.type === 'text') store.actions.startText(hit.id, false, hit);
  };

  const stageStyle: CSSProperties = useMemo(
    () => ({ width: vw * view.scale, height: vh * view.scale, transform: `translate(${view.tx}px, ${view.ty}px)` }),
    [vw, vh, view.scale, view.tx, view.ty],
  );
  const viewBox = `${vx} ${vy} ${vw} ${vh}`;

  return (
    <div
      ref={viewportRef}
      className={`ann-viewport${spaceDown ? ' is-panning' : ''} tool-${tool}`}
      tabIndex={0}
      role="application"
      aria-roledescription="canvas"
      aria-label="Screenshot canvas. Tool keys V R E A L T B C N; arrows nudge the selection; Delete removes it."
      onPointerDown={(e) => {
        // Background (outside the image): deselect / commit text.
        if (e.target === viewportRef.current) {
          const s = store.getState();
          if (s.editing) store.actions.commitText();
          else if (!s.crop) store.actions.select(null);
          viewportRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="ann-stage" style={stageStyle} data-testid="ann-stage">
        <svg className="stage-base" viewBox={viewBox} preserveAspectRatio="none" aria-hidden="true">
          <image href={originalUrl} x={0} y={0} width={imgW} height={imgH} preserveAspectRatio="none" />
          <RedactionRaster preview={preview} />
          <AnnotationsLayer />
        </svg>
        <PendingRedactions preview={preview} />
        <svg
          ref={uiRef}
          className="stage-ui"
          viewBox={viewBox}
          preserveAspectRatio="none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => finish(e)}
          onPointerCancel={(e) => finish(e, true)}
          onDoubleClick={onDoubleClick}
          onLostPointerCapture={(e) => gesture.current && finish(e as unknown as React.PointerEvent<SVGSVGElement>)}
        >
          <SelectionUi />
          <CropUi />
        </svg>
        <TextEditor onDone={() => viewportRef.current?.focus({ preventScroll: true })} />
      </div>
    </div>
  );
}
