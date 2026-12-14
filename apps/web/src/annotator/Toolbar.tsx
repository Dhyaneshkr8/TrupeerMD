import type { KeyboardEvent, ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Check,
  ChevronDown,
  Circle,
  Crop,
  EyeOff,
  Hash,
  Maximize,
  Minus,
  MousePointer2,
  MoveUpRight,
  Redo2,
  RotateCcw,
  Square,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, IconButton, mod } from '../ui/Button.tsx';
import { useShallow } from 'zustand/react/shallow';
import {
  PALETTE,
  styleTargetOf,
  useA,
  type AnnotatorState,
  useAnnotatorStore,
  userColor,
  userSize,
  type Aspect,
  type StyledTool,
  type Tool,
} from './store.ts';
import { fitScale, zoomAt } from './Stage.tsx';

const TOOLS: { tool: Tool; label: string; key: string; icon: ReactNode }[] = [
  { tool: 'select', label: 'Select', key: 'V', icon: <MousePointer2 size={17} /> },
  { tool: 'rect', label: 'Rectangle', key: 'R', icon: <Square size={17} /> },
  { tool: 'ellipse', label: 'Ellipse', key: 'E', icon: <Circle size={17} /> },
  { tool: 'arrow', label: 'Arrow', key: 'A', icon: <MoveUpRight size={17} /> },
  { tool: 'line', label: 'Line', key: 'L', icon: <Minus size={17} style={{ transform: 'rotate(-45deg)' }} /> },
  { tool: 'text', label: 'Text', key: 'T', icon: <Type size={17} /> },
  { tool: 'redact', label: 'Redact', key: 'B', icon: <EyeOff size={17} /> },
  { tool: 'crop', label: 'Crop', key: 'C', icon: <Crop size={17} /> },
  { tool: 'step', label: 'Step counter', key: 'N', icon: <Hash size={17} /> },
];

export const TOOL_KEYS: Record<string, Tool> = Object.fromEntries(TOOLS.map((t) => [t.key.toLowerCase(), t.tool]));

const ASPECTS: { value: Aspect; label: string }[] = [
  { value: 'free', label: 'Free' },
  { value: '16:9', label: '16:9' },
  { value: '4:3', label: '4:3' },
  { value: '1:1', label: '1:1' },
  { value: 'original', label: 'Original' },
];

const ARROW_STEP: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Arrow-key roving for a radiogroup (WAI-ARIA): ←/→/↑/↓ move to, and select, the next enabled radio.
 * Stops the event so the canvas shortcut for "nudge the selection" doesn't also fire.
 */
function rovingRadios(e: KeyboardEvent<HTMLElement>) {
  const d = ARROW_STEP[e.key];
  if (!d) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)')];
  const i = radios.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  e.stopPropagation();
  const next = radios[(i + d + radios.length) % radios.length]!;
  next.focus();
  next.click();
}

/** Which style target (tool) the toolbar controls right now, and its current values. */
function useStyleState() {
  return useA((s) => {
    const sel = s.selectedId ? s.hist.present.annotations.find((a) => a.id === s.selectedId) : null;
    const target = styleTargetOf(s);
    const color = sel
      ? userColor(sel)
      : s.editing && s.draft?.type === 'text'
        ? userColor(s.draft)
        : target
          ? s.styles[target].color
          : null;
    const size = sel
      ? userSize(sel, s.k)
      : target === 'redact'
        ? s.redactStrength
        : target
          ? s.styles[target].size
          : null;
    return `${target ?? ''}|${color ?? ''}|${size ?? ''}`;
  });
}

function Sep() {
  return <div className="ann-sep" role="separator" aria-orientation="vertical" />;
}

function SizeMenu({ target, size }: { target: StyledTool | null; size: number | null }) {
  const store = useAnnotatorStore();
  const isRedact = target === 'redact';
  const count = isRedact ? 3 : 6;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={!target}>
        <button
          className="ann-menu-btn"
          aria-label={isRedact ? 'Redaction strength' : 'Size'}
          title={`${isRedact ? 'Strength' : 'Size'} (1–${count})`}
        >
          <span className="size-glyph" style={{ height: Math.max(2, (size ?? 2) * (isRedact ? 2 : 1.2)) }} />
          <span className="ann-menu-val">{size ?? '–'}</span>
          <ChevronDown size={13} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu ann-menu" sideOffset={6} align="start">
          <DropdownMenu.Label className="menu-label">{isRedact ? 'Strength' : 'Size'}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={String(size ?? '')} onValueChange={(v) => store.actions.setSize(Number(v))}>
            {Array.from({ length: count }, (_, i) => i + 1).map((n) => (
              <DropdownMenu.RadioItem key={n} value={String(n)} className="menu-item">
                <span className="size-glyph" style={{ height: Math.max(2, n * (isRedact ? 2 : 1.2)) }} />
                <span style={{ flex: 1 }}>{isRedact ? ['Light', 'Medium', 'Heavy'][n - 1] : `Size ${n}`}</span>
                <kbd>{n}</kbd>
                <DropdownMenu.ItemIndicator>
                  <Check size={14} />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Radio({ value, label }: { value: string; label: string }) {
  return (
    <DropdownMenu.RadioItem value={value} className="menu-item">
      <span style={{ flex: 1 }}>{label}</span>
      <DropdownMenu.ItemIndicator>
        <Check size={14} />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  );
}

function StyleMenu({ target }: { target: StyledTool | null }) {
  const store = useAnnotatorStore();
  const { actions } = store;
  const vals = useA(
    useShallow((s: AnnotatorState) => {
      const sel = s.selectedId ? s.hist.present.annotations.find((a) => a.id === s.selectedId) : null;
      const d = s.editing && s.draft?.type === 'text' ? s.draft : null;
      return {
        head: sel?.type === 'arrow' ? sel.head : s.arrowHead,
        text: sel?.type === 'text' ? sel.style : d ? d.style : s.textStyle,
        mode: sel?.type === 'redact' ? sel.mode : s.redactMode,
        strength: sel?.type === 'redact' ? sel.strength : s.redactStrength,
        fill: sel && (sel.type === 'rect' || sel.type === 'ellipse') ? !!sel.fill : s.fill,
      };
    }),
  );
  const has =
    target === 'arrow' || target === 'text' || target === 'redact' || target === 'rect' || target === 'ellipse';
  const label =
    target === 'arrow'
      ? vals.head === 'both'
        ? 'Both ends'
        : 'End'
      : target === 'text'
        ? { plain: 'Plain', outline: 'Outline', box: 'Box', pill: 'Pill' }[vals.text]
        : target === 'redact'
          ? { pixelate: 'Pixelate', blur: 'Blur', blackout: 'Blackout' }[vals.mode]
          : target === 'rect' || target === 'ellipse'
            ? vals.fill
              ? 'Filled'
              : 'Outline'
            : 'Style';
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={!has}>
        <button className="ann-menu-btn" aria-label={`Style: ${label}`} data-testid="style-menu">
          <span className="ann-menu-val wide">{label}</span>
          <ChevronDown size={13} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu ann-menu" sideOffset={6} align="start">
          {target === 'arrow' && (
            <>
              <DropdownMenu.Label className="menu-label">Arrow head</DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={vals.head}
                onValueChange={(v) => actions.setArrowHead(v as 'end' | 'both')}
              >
                <Radio value="end" label="End" />
                <Radio value="both" label="Both ends" />
              </DropdownMenu.RadioGroup>
            </>
          )}
          {target === 'text' && (
            <>
              <DropdownMenu.Label className="menu-label">Text style</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={vals.text} onValueChange={(v) => actions.setTextStyle(v as 'plain')}>
                <Radio value="plain" label="Plain" />
                <Radio value="outline" label="Outline" />
                <Radio value="box" label="Solid box" />
                <Radio value="pill" label="Rounded pill" />
              </DropdownMenu.RadioGroup>
            </>
          )}
          {target === 'redact' && (
            <>
              <DropdownMenu.Label className="menu-label">Redaction</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={vals.mode} onValueChange={(v) => actions.setRedactMode(v as 'blur')}>
                <Radio value="pixelate" label="Pixelate" />
                <Radio value="blur" label="Blur" />
                <Radio value="blackout" label="Blackout" />
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator className="menu-sep" />
              <DropdownMenu.Label className="menu-label">Strength</DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={String(vals.strength)}
                onValueChange={(v) => actions.setRedactStrength(Number(v))}
              >
                <Radio value="1" label="Light" />
                <Radio value="2" label="Medium" />
                <Radio value="3" label="Heavy" />
              </DropdownMenu.RadioGroup>
            </>
          )}
          {(target === 'rect' || target === 'ellipse') && (
            <>
              <DropdownMenu.Label className="menu-label">Shape</DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={vals.fill ? 'fill' : 'outline'}
                onValueChange={(v) => actions.setFill(v === 'fill')}
              >
                <Radio value="outline" label="Outline" />
                <Radio value="fill" label="Filled" />
              </DropdownMenu.RadioGroup>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Toolbar(props: {
  dirty: boolean;
  saving: boolean;
  onApply(): void;
  onCancel(): void;
  onRevert(): void;
}) {
  const store = useAnnotatorStore();
  const { actions } = store;
  const tool = useA((s) => s.tool);
  const canUndo = useA((s) => s.hist.past.length > 0 || !!s.crop);
  const canRedo = useA((s) => s.hist.future.length > 0);
  const scale = useA((s) => s.view.scale);
  const hasCrop = useA((s) => !!s.hist.present.crop || !!s.crop);
  const canRevert = useA((s) => !!s.hist.present.crop || s.hist.present.annotations.length > 0);
  const [target, color, size] = useStyleState().split('|') as [string, string, string];
  const t = (target || null) as StyledTool | null;
  const colorEnabled = !!t && t !== 'redact';
  const sizeNum = size ? Number(size) : null;

  return (
    <div
      className="ann-toolbar"
      role="toolbar"
      aria-label="Screenshot tools"
      onClick={(e) => {
        // Mouse users: hand focus back to the canvas after picking a tool so Space-pan and
        // shortcuts work immediately. Keyboard activation (detail 0) keeps focus on the button.
        if (e.detail > 0 && (e.target as HTMLElement).closest('[data-tool], .swatch')) {
          document.querySelector<HTMLElement>('.ann-viewport')?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="ann-group" role="group" aria-label="Tools">
        {TOOLS.map((x) => (
          <IconButton
            key={x.tool}
            label={x.label}
            shortcut={x.key}
            active={tool === x.tool}
            data-tool={x.tool}
            onClick={() => actions.setTool(x.tool)}
          >
            {x.icon}
          </IconButton>
        ))}
      </div>
      <Sep />
      <div className="ann-group ann-colors" role="radiogroup" aria-label="Colour" onKeyDown={rovingRadios}>
        {PALETTE.map((c, i) => {
          const checked = colorEnabled && color.toLowerCase() === c.value.toLowerCase();
          const anyChecked = colorEnabled && PALETTE.some((p) => p.value.toLowerCase() === color.toLowerCase());
          return (
            <button
              key={c.value}
              role="radio"
              tabIndex={checked || (!anyChecked && i === 0) ? 0 : -1}
              aria-checked={checked}
              aria-label={c.name}
              title={c.name}
              disabled={!colorEnabled}
              className="swatch"
              style={{ ['--sw' as string]: c.value }}
              onClick={() => actions.setColor(c.value)}
            />
          );
        })}
        <label
          className={`swatch custom${colorEnabled && !PALETTE.some((p) => p.value.toLowerCase() === color.toLowerCase()) ? ' is-custom' : ''}${colorEnabled ? '' : ' is-disabled'}`}
          title="Custom colour"
          aria-disabled={!colorEnabled}
        >
          <input
            type="color"
            aria-label="Custom colour"
            disabled={!colorEnabled}
            value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#e5484d'}
            onChange={(e) => actions.setColor(e.target.value.toUpperCase())}
          />
        </label>
      </div>
      <Sep />
      <SizeMenu target={t} size={sizeNum} />
      <StyleMenu target={t} />
      <Sep />
      <IconButton label="Undo" shortcut="Mod+Z" disabled={!canUndo} onClick={() => actions.undo()}>
        <Undo2 size={17} />
      </IconButton>
      <IconButton label="Redo" shortcut="Mod+Shift+Z" disabled={!canRedo} onClick={() => actions.redo()}>
        <Redo2 size={17} />
      </IconButton>
      <Sep />
      <IconButton label="Zoom out" shortcut="Mod+Minus" onClick={() => zoomAt(store, scale / 1.25)}>
        <ZoomOut size={17} />
      </IconButton>
      <button
        className="ann-zoom"
        aria-label={`Zoom ${Math.round(scale * 100)}%. Fit to screen`}
        title={`Fit (${mod}0)`}
        onClick={() => actions.setView({ fit: true, scale: fitScale(store.getState()) })}
      >
        {Math.round(scale * 100)}%
      </button>
      <IconButton label="Zoom in" shortcut="Mod+Plus" onClick={() => zoomAt(store, scale * 1.25)}>
        <ZoomIn size={17} />
      </IconButton>
      <IconButton label="Fit to screen" shortcut="Mod+0" onClick={() => actions.setView({ fit: true })}>
        <Maximize size={16} />
      </IconButton>
      <div className="ann-spacer" />
      <Button variant="ghost" size="sm" disabled={!hasCrop} onClick={() => actions.resetCrop()}>
        Reset crop
      </Button>
      <IconButton label="Revert to original" disabled={!canRevert} onClick={props.onRevert}>
        <RotateCcw size={16} />
      </IconButton>
      <Sep />
      <Button variant="secondary" size="sm" onClick={props.onCancel}>
        Cancel
      </Button>
      <Button
        variant="primary"
        size="sm"
        onClick={props.onApply}
        disabled={props.saving}
        title={`Apply (${mod}↵)`}
        data-testid="ann-apply"
      >
        {props.dirty && <span className="dirty-dot" aria-label="Unsaved changes" />}
        {props.saving ? 'Saving…' : 'Apply'}
      </Button>
    </div>
  );
}

export function CropBar() {
  const store = useAnnotatorStore();
  const crop = useA((s) => s.crop);
  if (!crop) return null;
  return (
    <div className="ann-cropbar" role="group" aria-label="Crop">
      <div className="ann-seg" role="radiogroup" aria-label="Aspect ratio" onKeyDown={rovingRadios}>
        {ASPECTS.map((a) => (
          <button
            key={a.value}
            role="radio"
            tabIndex={crop.aspect === a.value ? 0 : -1}
            aria-checked={crop.aspect === a.value}
            className={crop.aspect === a.value ? 'is-on' : ''}
            onClick={() => store.actions.setAspect(a.value)}
          >
            {a.label}
          </button>
        ))}
      </div>
      <span className="ann-dims" aria-live="polite">
        {Math.round(crop.rect.w)} × {Math.round(crop.rect.h)}
      </span>
      <Button variant="ghost" size="sm" onClick={() => store.actions.resetCrop()}>
        Reset
      </Button>
      <Button variant="secondary" size="sm" onClick={() => store.actions.cancelCrop()} title="Cancel crop (Esc)">
        Cancel
      </Button>
      <Button
        variant="primary"
        size="sm"
        onClick={() => {
          store.actions.applyCrop();
          store.actions.setTool('select');
        }}
        title="Apply crop (Enter)"
        data-testid="crop-done"
      >
        Done
      </Button>
    </div>
  );
}
