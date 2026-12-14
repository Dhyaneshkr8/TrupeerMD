import { createContext, useContext } from 'react';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { nanoid } from 'nanoid';
import { bounds, contrastInk, stableStringify, translate, type Box } from '@truppermd/annotations';
import {
  annotationScale,
  FONT_PRESETS,
  normalizeCrop,
  STROKE_PRESETS,
  type Annotation,
  type ImageEdits,
  type RedactMode,
  type TextAnnotation,
  type TextStyle,
} from '@truppermd/shared';
import { commit, createHistory, redo, undo, type History } from './history.ts';
import { fitRatio, tidy } from './geom.ts';
import { measureText } from './text.ts';

export type Tool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'line' | 'text' | 'redact' | 'crop' | 'step';
export type StyledTool = 'rect' | 'ellipse' | 'arrow' | 'line' | 'text' | 'step' | 'redact';
export type Aspect = 'free' | '16:9' | '4:3' | '1:1' | 'original';

export const PALETTE = [
  { name: 'Red', value: '#E5484D' },
  { name: 'Sage', value: '#4C5D44' },
  { name: 'Ink', value: '#1C1A16' },
  { name: 'Butter', value: '#FCCE58' },
  { name: 'Blue', value: '#2F6FEB' },
  { name: 'White', value: '#FFFFFF' },
] as const;
const DEFAULT_COLOR = '#E5484D';
/** Step badge diameters for size keys 1–6 (original px at scale 1). */
export const STEP_PRESETS = [20, 26, 32, 40, 52, 68] as const;

export interface ToolStyle {
  color: string;
  /** 1..6 */
  size: number;
}

export interface ViewState {
  scale: number;
  tx: number;
  ty: number;
  fit: boolean;
}

export interface AnnotatorState {
  imageId: string;
  imgW: number;
  imgH: number;
  /** annotationScale(imgW). */
  k: number;
  hist: History;
  /** Edits as loaded (for dirty tracking). */
  savedKey: string;
  tool: Tool;
  styles: Record<StyledTool, ToolStyle>;
  arrowHead: 'end' | 'both';
  textStyle: TextStyle;
  redactMode: RedactMode;
  redactStrength: number;
  fill: boolean;
  /** Primary selection (drives handles, toolbar style, text editing). */
  selectedId: string | null;
  /** The rest of a multi-selection (shift-click / rubber band); ignored when `selectedId` is null. */
  extraIds: string[];
  /** Live (uncommitted) copies while a multi-selection is being dragged. */
  groupDraft: Annotation[] | null;
  /** Rubber-band rectangle while dragging on empty canvas. */
  marquee: Box | null;
  /** Live (uncommitted) version of a new or transformed annotation. Replaces the same id. */
  draft: Annotation | null;
  /** Text annotation currently being edited inline (its live copy is `draft`). */
  editing: { id: string; isNew: boolean } | null;
  /** Crop mode working rectangle (full-image coordinates). */
  crop: { rect: Box; aspect: Aspect } | null;
  view: ViewState;
  viewport: { w: number; h: number };
  spaceDown: boolean;
  /** Bumped to abort an in-progress pointer gesture (Escape, delete, undo/redo …). */
  gestureNonce: number;
}

/** Every selected id, primary last (so it stays on top of any visual stack of handles). */
export function selectionIds(s: Pick<AnnotatorState, 'selectedId' | 'extraIds' | 'hist'>): string[] {
  if (!s.selectedId) return [];
  const have = new Set(s.hist.present.annotations.map((a) => a.id));
  return [...s.extraIds, s.selectedId].filter((id, i, all) => have.has(id) && all.indexOf(id) === i);
}

/**
 * In-memory annotation clipboard. Module-level (not per store) so it survives closing one
 * screenshot's annotator and opening another's within the same page session.
 */
let clipboard: { items: Annotation[]; pastes: number } = { items: [], pastes: 0 };
/** Test hook: start from an empty clipboard. */
export function clearClipboard() {
  clipboard = { items: [], pastes: 0 };
}

/** The tool whose style the toolbar controls: the selected object's type, else the active tool. */
export function styleTargetOf(s: Pick<AnnotatorState, 'hist' | 'selectedId' | 'editing' | 'tool'>): StyledTool | null {
  const a = s.selectedId ? s.hist.present.annotations.find((x) => x.id === s.selectedId) : null;
  if (a) return a.type;
  if (s.editing) return 'text';
  return s.tool === 'select' || s.tool === 'crop' ? null : s.tool;
}

const sizeIndex = (value: number, presets: readonly number[], k: number) => {
  let best = 0;
  presets.forEach((p, i) => {
    if (Math.abs(p * k - value) < Math.abs(presets[best]! * k - value)) best = i;
  });
  return best + 1;
};

/** The colour the user picked for an annotation (text box/pill store it as the background). */
export function userColor(a: Annotation): string | null {
  switch (a.type) {
    case 'rect':
    case 'ellipse':
    case 'line':
    case 'arrow':
      return a.stroke;
    case 'text':
      return a.style === 'box' || a.style === 'pill' ? (a.background ?? a.color) : a.color;
    case 'step':
      return a.color;
    case 'redact':
      return null;
  }
}

export function userSize(a: Annotation, k: number): number {
  switch (a.type) {
    case 'rect':
    case 'ellipse':
    case 'line':
    case 'arrow':
      return sizeIndex(a.strokeWidth, STROKE_PRESETS, k);
    case 'text':
      return sizeIndex(a.fontSize, FONT_PRESETS, k);
    case 'step':
      return sizeIndex(a.size, STEP_PRESETS, k);
    case 'redact':
      return a.strength;
  }
}

function textColors(style: TextStyle, c: string): Pick<TextAnnotation, 'color' | 'background'> {
  return style === 'box' || style === 'pill' ? { color: contrastInk(c), background: c } : { color: c, background: null };
}

/** Re-measure after any change to text, size or style. */
export function remeasure(a: TextAnnotation): TextAnnotation {
  return { ...a, ...measureText(a) };
}

function applyStyle(a: Annotation, patch: { color?: string; size?: number }, k: number): Annotation {
  const { color, size } = patch;
  const i = size ? Math.max(0, Math.min(5, size - 1)) : -1;
  switch (a.type) {
    case 'rect':
    case 'ellipse':
      return {
        ...a,
        ...(color ? { stroke: color, fill: a.fill ? color : null } : {}),
        ...(i >= 0 ? { strokeWidth: STROKE_PRESETS[i]! * k } : {}),
      };
    case 'line':
    case 'arrow':
      return { ...a, ...(color ? { stroke: color } : {}), ...(i >= 0 ? { strokeWidth: STROKE_PRESETS[i]! * k } : {}) };
    case 'text': {
      let t: TextAnnotation = { ...a, ...(color ? textColors(a.style, color) : {}) };
      if (i >= 0) t = remeasure({ ...t, fontSize: FONT_PRESETS[i]! * k });
      return t;
    }
    case 'step': {
      if (i < 0) return { ...a, ...(color ? { color } : {}) };
      return { ...a, ...(color ? { color } : {}), size: STEP_PRESETS[i]! * k };
    }
    case 'redact':
      return size ? { ...a, strength: Math.max(1, Math.min(3, size)) } : a;
  }
}

export function editsKey(e: ImageEdits): string {
  return stableStringify(e);
}

export type AnnotatorStore = StoreApi<AnnotatorState> & { actions: ReturnType<typeof makeActions> };

export function createAnnotatorStore(imageId: string, imgW: number, imgH: number, edits: ImageEdits): AnnotatorStore {
  const k = annotationScale(imgW);
  const styles = Object.fromEntries(
    (['rect', 'ellipse', 'arrow', 'line', 'text', 'step', 'redact'] as StyledTool[]).map((t) => [
      t,
      { color: DEFAULT_COLOR, size: t === 'text' ? 3 : t === 'step' ? 3 : t === 'redact' ? 2 : t === 'arrow' ? 3 : 2 },
    ]),
  ) as Record<StyledTool, ToolStyle>;
  const store = createStore<AnnotatorState>(() => ({
    imageId,
    imgW,
    imgH,
    k,
    hist: createHistory(edits),
    savedKey: editsKey(edits),
    tool: 'select',
    styles,
    arrowHead: 'end',
    textStyle: 'outline',
    redactMode: 'pixelate',
    redactStrength: 2,
    fill: false,
    selectedId: null,
    extraIds: [],
    groupDraft: null,
    marquee: null,
    draft: null,
    editing: null,
    crop: null,
    view: { scale: 1, tx: 0, ty: 0, fit: true },
    viewport: { w: 0, h: 0 },
    spaceDown: false,
    gestureNonce: 0,
  }));
  // `extraIds` only means something next to the primary it was built with: whenever the primary
  // changes through any other path (undo, text editing, tool switch …) the extras are dropped.
  store.subscribe((s, prev) => {
    if (s.extraIds.length && s.selectedId !== prev.selectedId && s.extraIds === prev.extraIds) store.setState({ extraIds: [] });
  });
  return Object.assign(store, { actions: makeActions(store) });
}

function makeActions(store: StoreApi<AnnotatorState>) {
  const get = store.getState;
  const set = store.setState;

  const present = () => get().hist.present;
  const find = (id: string | null) => (id ? (present().annotations.find((a) => a.id === id) ?? null) : null);

  function commitEdits(next: ImageEdits, key?: string) {
    const s = get();
    const hist = commit(s.hist, next, key);
    const sel = s.selectedId && next.annotations.some((a) => a.id === s.selectedId) ? s.selectedId : null;
    const extra = s.extraIds.filter((id) => next.annotations.some((a) => a.id === id));
    set({ hist, selectedId: sel, ...(extra.length !== s.extraIds.length ? { extraIds: extra } : {}) });
  }

  function replaceAnnotation(a: Annotation, key?: string) {
    const p = present();
    const exists = p.annotations.some((x) => x.id === a.id);
    const annotations = exists ? p.annotations.map((x) => (x.id === a.id ? a : x)) : [...p.annotations, a];
    commitEdits({ ...p, annotations }, key);
  }

  const selection = () => selectionIds(get());
  /** Coalesce rapid restyles of the SAME selection into one undo step. */
  const styleKey = () => `style:${selection().join(',')}`;

  /** Apply `fn` to every selected annotation as ONE undo step. */
  function updateSelected(fn: (a: Annotation) => Annotation, key?: string) {
    const ids = new Set(selection());
    if (!ids.size) return false;
    const p = present();
    let changed = false;
    const annotations = p.annotations.map((a) => {
      if (!ids.has(a.id)) return a;
      const next = tidy(fn(a));
      if (stableStringify(next) === stableStringify(a)) return a;
      changed = true;
      return next;
    });
    if (changed) commitEdits({ ...p, annotations }, key);
    return true;
  }

  /** Re-id and offset copies; step badges are renumbered after the existing ones. */
  function cloneAll(items: readonly Annotation[], offset: number): Annotation[] {
    const out: Annotation[] = [];
    let n = nextStep(present().annotations);
    for (const a of items) {
      const c = { ...translate(a, offset, offset), id: nanoid(10) } as Annotation;
      if (c.type === 'step') c.n = n++;
      out.push(tidy(c));
    }
    return out;
  }

  function select_(ids: string[]) {
    if (!ids.length) set({ selectedId: null, extraIds: [] });
    else set({ selectedId: ids[ids.length - 1]!, extraIds: ids.slice(0, -1) });
  }

  /** Finish an inline text session (one undo step). Empty text deletes the annotation. */
  function commitText() {
    const s = get();
    if (!s.editing) return;
    const draft = s.draft && s.draft.id === s.editing.id && s.draft.type === 'text' ? s.draft : null;
    const id = s.editing.id;
    set({ editing: null, draft: null });
    const p = present();
    if (!draft || !draft.text.trim()) {
      if (p.annotations.some((a) => a.id === id)) commitEdits({ ...p, annotations: p.annotations.filter((a) => a.id !== id) });
      set({ selectedId: null });
      return;
    }
    const next = tidy(remeasure({ ...draft, text: draft.text.replace(/\s+$/, '') }));
    const before = find(id);
    // Opening and closing the editor without changing anything must not add an undo step.
    if (!before || stableStringify(before) !== stableStringify(next)) replaceAnnotation(next);
    set({ selectedId: id });
  }

  function applyCrop() {
    const s = get();
    if (!s.crop) return;
    const crop = normalizeCrop(s.crop.rect, s.imgW, s.imgH);
    const p = present();
    set({ crop: null, view: { ...s.view, fit: true } });
    if (stableStringify(crop) !== stableStringify(p.crop)) commitEdits({ ...p, crop });
  }

  function cropRatio(aspect: Aspect): number | null {
    const s = get();
    switch (aspect) {
      case 'free':
        return null;
      case '16:9':
        return 16 / 9;
      case '4:3':
        return 4 / 3;
      case '1:1':
        return 1;
      case 'original':
        return s.imgW / s.imgH;
    }
  }

  const actions = {
    commitEdits,
    replaceAnnotation,
    commitText,
    applyCrop,
    cropRatio,
    isDirty: () => editsKey(present()) !== get().savedKey,

    setTool(tool: Tool) {
      const s = get();
      if (s.editing) commitText();
      if (s.crop && tool !== 'crop') applyCrop();
      if (tool === 'crop' && !get().crop) {
        const p = present();
        const rect = p.crop ?? { x: 0, y: 0, w: s.imgW, h: s.imgH };
        set({ crop: { rect: { ...rect }, aspect: 'free' }, selectedId: null, view: { ...get().view, fit: true } });
      }
      set({ tool, ...(tool !== 'select' ? { selectedId: null } : {}) });
    },

    select(id: string | null) {
      set({ selectedId: id, extraIds: [] });
    },

    /** Shift-click: add to / remove from the selection. */
    toggleSelect(id: string) {
      const cur = selection();
      select_(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
    },

    /** Replace the selection (last id becomes primary). */
    selectMany(ids: string[]) {
      select_(ids);
    },

    selectAll() {
      select_(present().annotations.map((a) => a.id));
    },

    selection,

    undo() {
      const s = get();
      if (s.editing) commitText();
      if (s.crop) {
        const stored = present().crop ?? { x: 0, y: 0, w: s.imgW, h: s.imgH };
        if (stableStringify(stored) !== stableStringify(s.crop.rect)) {
          set({ crop: { ...s.crop, rect: { ...stored } } });
          return;
        }
      }
      const hist = undo(get().hist);
      set({ hist, draft: null, selectedId: hist.present.annotations.some((a) => a.id === get().selectedId) ? get().selectedId : null });
      if (get().crop) set({ crop: { ...get().crop!, rect: { ...(hist.present.crop ?? { x: 0, y: 0, w: s.imgW, h: s.imgH }) } } });
    },

    redo() {
      if (get().editing) commitText();
      const s = get(); // re-read: commitText may have changed the history
      const hist = redo(s.hist);
      set({ hist, draft: null, selectedId: hist.present.annotations.some((a) => a.id === s.selectedId) ? s.selectedId : null });
      if (s.crop) set({ crop: { ...s.crop, rect: { ...(hist.present.crop ?? { x: 0, y: 0, w: s.imgW, h: s.imgH }) } } });
    },

    styleTarget: (): StyledTool | null => styleTargetOf(get()),

    /** Abort whatever pointer gesture is in progress (the stage listens). */
    abortGesture() {
      set({ gestureNonce: get().gestureNonce + 1 });
    },

    setColor(color: string) {
      const s = get();
      const target = actions.styleTarget();
      if (!target) return;
      set({ styles: { ...s.styles, [target]: { ...s.styles[target], color } } });
      updateSelected((a) => applyStyle(a, { color }, s.k), styleKey());
    },

    setSize(size: number) {
      const s = get();
      const target = actions.styleTarget();
      if (!target) return;
      if (target === 'redact') {
        const strength = Math.max(1, Math.min(3, size));
        set({ redactStrength: strength });
        updateSelected((a) => applyStyle(a, { size: strength }, s.k), styleKey());
        return;
      }
      set({ styles: { ...s.styles, [target]: { ...s.styles[target], size } } });
      updateSelected((a) => applyStyle(a, { size }, s.k), styleKey());
    },

    setArrowHead(head: 'end' | 'both') {
      set({ arrowHead: head });
      updateSelected((a) => (a.type === 'arrow' ? { ...a, head } : a));
    },

    setTextStyle(style: TextStyle) {
      set({ textStyle: style });
      updateSelected((a) =>
        a.type === 'text' ? remeasure({ ...a, style, ...textColors(style, userColor(a) ?? DEFAULT_COLOR) }) : a,
      );
    },

    setRedactMode(mode: RedactMode) {
      set({ redactMode: mode });
      updateSelected((a) => (a.type === 'redact' ? { ...a, mode } : a));
    },

    setRedactStrength(strength: number) {
      set({ redactStrength: strength });
      updateSelected((a) => (a.type === 'redact' ? { ...a, strength } : a));
    },

    setFill(fill: boolean) {
      set({ fill });
      updateSelected((a) => (a.type === 'rect' || a.type === 'ellipse' ? { ...a, fill: fill ? a.stroke : null } : a));
    },

    deleteSelected() {
      const ids = new Set(selection());
      if (!ids.size) return;
      const p = present();
      commitEdits({ ...p, annotations: p.annotations.filter((a) => !ids.has(a.id)) });
      set({ selectedId: null, extraIds: [] });
    },

    duplicateSelected() {
      const ids = new Set(selection());
      const items = present().annotations.filter((a) => ids.has(a.id)); // z-order preserved
      if (!items.length) return;
      const copies = cloneAll(items, 10 * get().k);
      const p = present();
      commitEdits({ ...p, annotations: [...p.annotations, ...copies] });
      select_(copies.map((c) => c.id));
    },

    /** Copy the selection to the in-memory clipboard. Returns how many annotations were copied. */
    copySelected(): number {
      const ids = new Set(selection());
      const items = present().annotations.filter((a) => ids.has(a.id));
      if (!items.length) return 0;
      clipboard = { items: structuredClone(items), pastes: 0 };
      return items.length;
    },

    cutSelected(): number {
      const n = actions.copySelected();
      if (n) actions.deleteSelected();
      return n;
    },

    /** Paste with a growing diagonal offset so repeated pastes don't stack exactly. Returns the count. */
    paste(): number {
      if (!clipboard.items.length) return 0;
      const s = get();
      clipboard.pastes++;
      const copies = cloneAll(clipboard.items, 10 * s.k * clipboard.pastes);
      // Keep pasted objects inside the image when it is smaller than the source.
      const fitted = copies.map((c) => {
        const b = bounds(c);
        const dx = b.x > s.imgW - 8 ? s.imgW - 8 - b.x : 0;
        const dy = b.y > s.imgH - 8 ? s.imgH - 8 - b.y : 0;
        return dx || dy ? tidy(translate(c, dx, dy)) : c;
      });
      const p = present();
      set({ tool: 'select' });
      commitEdits({ ...p, annotations: [...p.annotations, ...fitted] });
      select_(fitted.map((c) => c.id));
      return fitted.length;
    },

    nudge(dx: number, dy: number) {
      const ids = selection();
      updateSelected((a) => translate(a, dx, dy), `move:${ids.join(',')}`);
    },

    /** Reorder the whole selection together, preserving its internal stacking. */
    zOrder(dir: 'forward' | 'backward' | 'front' | 'back') {
      const ids = new Set(selection());
      if (!ids.size) return;
      const p = present();
      let list = [...p.annotations];
      const sel = (a: Annotation) => ids.has(a.id);
      if (dir === 'front') list = [...list.filter((a) => !sel(a)), ...list.filter(sel)];
      else if (dir === 'back') list = [...list.filter(sel), ...list.filter((a) => !sel(a))];
      else if (dir === 'forward') {
        for (let i = list.length - 2; i >= 0; i--) if (sel(list[i]!) && !sel(list[i + 1]!)) [list[i], list[i + 1]] = [list[i + 1]!, list[i]!];
      } else {
        for (let i = 1; i < list.length; i++) if (sel(list[i]!) && !sel(list[i - 1]!)) [list[i], list[i - 1]] = [list[i - 1]!, list[i]!];
      }
      if (list.every((a, i) => a === p.annotations[i])) return;
      commitEdits({ ...p, annotations: list });
    },

    /** Commit a finished group drag as one undo step. */
    commitGroup(moved: Annotation[]) {
      const by = new Map(moved.map((a) => [a.id, a]));
      const p = present();
      commitEdits({ ...p, annotations: p.annotations.map((a) => by.get(a.id) ?? a) });
    },

    // ---- text ----
    startText(id: string, isNew: boolean, initial: TextAnnotation) {
      set({ editing: { id, isNew }, draft: initial, selectedId: id });
    },
    updateText(text: string) {
      const d = get().draft;
      if (d?.type !== 'text') return;
      set({ draft: remeasure({ ...d, text }) });
    },
    newText(x: number, y: number): TextAnnotation {
      const s = get();
      const st = s.styles.text;
      const fontSize = FONT_PRESETS[st.size - 1]! * s.k;
      const base: TextAnnotation = {
        id: nanoid(10),
        type: 'text',
        x,
        y,
        text: '',
        fontSize,
        style: s.textStyle,
        ...textColors(s.textStyle, st.color),
        w: 0,
        h: 0,
      };
      return tidy(remeasure(base));
    },

    // ---- crop ----
    setCropRect(rect: Box) {
      const c = get().crop;
      if (c) set({ crop: { ...c, rect } });
    },
    setAspect(aspect: Aspect) {
      const c = get().crop;
      if (!c) return;
      const ratio = cropRatio(aspect);
      set({ crop: { aspect, rect: ratio ? fitRatio(c.rect, ratio) : c.rect } });
    },
    cancelCrop() {
      set({ crop: null, tool: 'select', view: { ...get().view, fit: true } });
    },
    resetCrop() {
      const s = get();
      if (s.crop) set({ crop: { ...s.crop, rect: { x: 0, y: 0, w: s.imgW, h: s.imgH } } });
      const p = present();
      if (p.crop) commitEdits({ ...p, crop: null });
      set({ view: { ...get().view, fit: true } });
    },

    revertAll() {
      set({ crop: null, editing: null, draft: null, groupDraft: null, marquee: null, selectedId: null, extraIds: [], tool: 'select', view: { ...get().view, fit: true } });
      const p = present();
      const cleared: ImageEdits = { ...p, crop: null, annotations: [] };
      if (editsKey(p) !== editsKey(cleared)) commitEdits(cleared);
    },

    /** Replace everything with a server copy (after "Reload theirs"). */
    resetTo(edits: ImageEdits) {
      set({
        hist: createHistory(edits),
        savedKey: editsKey(edits),
        crop: null,
        editing: null,
        draft: null,
        groupDraft: null,
        selectedId: null,
        extraIds: [],
        view: { ...get().view, fit: true },
      });
    },
    markSaved(edits: ImageEdits) {
      set({ savedKey: editsKey(edits) });
    },

    // ---- view ----
    setView(view: Partial<ViewState>) {
      set({ view: { ...get().view, ...view } });
    },
    setViewport(w: number, h: number) {
      set({ viewport: { w, h } });
    },
  };
  return actions;
}

export function nextStep(annotations: readonly Annotation[]): number {
  let n = 0;
  for (const a of annotations) if (a.type === 'step') n = Math.max(n, a.n);
  return Math.min(999, n + 1);
}

/** Visible rect in image px for the current mode: full image while cropping, else the crop. */
export function viewRect(s: Pick<AnnotatorState, 'crop' | 'hist' | 'imgW' | 'imgH'>): Box {
  if (s.crop) return { x: 0, y: 0, w: s.imgW, h: s.imgH };
  return normalizeCrop(s.hist.present.crop, s.imgW, s.imgH) ?? { x: 0, y: 0, w: s.imgW, h: s.imgH };
}

export const StoreContext = createContext<AnnotatorStore | null>(null);

export function useAnnotatorStore(): AnnotatorStore {
  const s = useContext(StoreContext);
  if (!s) throw new Error('Annotator store missing');
  return s;
}

export function useA<T>(selector: (s: AnnotatorState) => T): T {
  return useStore(useAnnotatorStore(), selector);
}
