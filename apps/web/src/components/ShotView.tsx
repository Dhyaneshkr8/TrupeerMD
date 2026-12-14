import { createElement, useMemo, type ReactNode } from 'react';
import { overlaySpec, type El } from '@truppermd/annotations';
import { imageRenderUrl, visibleRect, type ImageEdits } from '@truppermd/shared';

const ATTR_MAP: Record<string, string> = {
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'paint-order': 'paintOrder',
  'fill-opacity': 'fillOpacity',
  'stroke-opacity': 'strokeOpacity',
  'xml:space': 'xmlSpace',
  class: 'className',
};

/** Map the shared overlay element tree to React SVG elements (same tree print serialises). */
export function renderEl(el: El, key: string | number): ReactNode {
  const props: Record<string, unknown> = { key };
  for (const [k, v] of Object.entries(el.attrs)) props[ATTR_MAP[k] ?? k] = v;
  const children: ReactNode[] = [];
  if (el.text !== undefined) children.push(el.text);
  el.children?.forEach((c, i) => children.push(renderEl(c, i)));
  return createElement(el.tag, props, ...children);
}

export function Overlay({
  edits,
  width,
  height,
  className = 'shot-overlay',
}: {
  edits: ImageEdits;
  width: number;
  height: number;
  className?: string;
}) {
  const spec = useMemo(() => overlaySpec(edits, width, height), [edits, width, height]);
  return (
    <svg className={className} viewBox={spec.viewBox} preserveAspectRatio="none" aria-hidden="true">
      {spec.elements.map((e, i) => renderEl(e, i))}
    </svg>
  );
}

/**
 * A screenshot exactly as it prints: server base raster (crop + redactions baked) + vector overlay,
 * in a box with the visible aspect ratio. Used by the editor image block and history preview.
 */
export function ShotView(props: {
  imageId: string;
  rev: number;
  width: number;
  height: number;
  edits: ImageEdits;
  hasAlpha?: boolean;
  alt: string;
  /** Requested display width in CSS px (server buckets it). */
  displayWidth?: number;
  className?: string;
}) {
  const vis = visibleRect(props.edits, props.width, props.height);
  const dpr = typeof window === 'undefined' ? 1 : Math.min(2, window.devicePixelRatio || 1);
  const w = props.displayWidth ? Math.ceil(props.displayWidth * dpr) : undefined;
  return (
    <figure
      className={`shot${props.hasAlpha ? ' alpha' : ''}${props.className ? ` ${props.className}` : ''}`}
      style={{ aspectRatio: `${vis.w} / ${vis.h}`, width: `min(100%, ${vis.w}px)` }}
    >
      <img
        className="shot-base"
        src={imageRenderUrl(props.imageId, props.rev, w)}
        alt={props.alt}
        width={vis.w}
        height={vis.h}
        decoding="async"
        draggable={false}
      />
      <Overlay edits={props.edits} width={props.width} height={props.height} />
    </figure>
  );
}
