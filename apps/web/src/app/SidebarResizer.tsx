import { useRef } from 'react';
import { useUi } from '../state/store.ts';
import { clampSidebarWidth, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from '../state/sidebarWidth.ts';

const STEP = 16;

/**
 * Drag handle on the sidebar's right edge (Obsidian-style). While dragging only the CSS variable is
 * updated (no React re-render per pointer move); the width is committed to the store on release.
 * Keyboard: ←/→ resize, Home/End jump to min/max, double-click or Enter resets.
 */
export function SidebarResizer() {
  const width = useUi((s) => s.sidebarWidth);
  const setWidth = useUi((s) => s.setSidebarWidth);
  const drag = useRef<{ startX: number; startW: number; app: HTMLElement; w: number } | null>(null);

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const app = e.currentTarget.closest<HTMLElement>('.app');
    if (!app) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: width, app, w: width };
    app.classList.add('is-resizing');
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.w = clampSidebarWidth(d.startW + e.clientX - d.startX, window.innerWidth);
    d.app.style.setProperty('--sidebar-w', `${d.w}px`);
  };
  const end = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.app.classList.remove('is-resizing');
    setWidth(d.w);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const next =
      e.key === 'ArrowLeft'
        ? width - STEP
        : e.key === 'ArrowRight'
          ? width + STEP
          : e.key === 'Home'
            ? SIDEBAR_MIN
            : e.key === 'End'
              ? SIDEBAR_MAX
              : e.key === 'Enter'
                ? SIDEBAR_DEFAULT
                : null;
    if (next === null) return;
    e.preventDefault();
    setWidth(clampSidebarWidth(next, window.innerWidth));
  };

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      data-testid="sidebar-resizer"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)}
      onKeyDown={onKey}
    />
  );
}
