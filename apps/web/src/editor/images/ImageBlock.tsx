import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Popover from '@radix-ui/react-popover';
import { Copy, Download, ImageOff, MoveHorizontal, ImageUp, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { MIN_DISPLAY_WIDTH, imageIdFromUrl, normalizeDisplayWidth, visibleRect, type ImageDto } from '@truppermd/shared';
import { api, ApiError } from '../../api/client.ts';
import { keys, setImage } from '../../api/queryClient.ts';
import { ShotView } from '../../components/ShotView.tsx';
import { copyPng, downloadPng } from './renderPng.ts';
import { uploads, type UploadEntry } from './uploads.ts';

/** Content column width (A4 print content width) — the display raster bucket. */
const DISPLAY_WIDTH = 658;

export interface ImageBlockActions {
  setAlt(alt: string): void;
  remove(): void;
  replace(): void;
  retry(uploadId: string): void;
  cancel(uploadId: string): void;
  openAnnotator(imageId: string): void;
  focusEditor(): void;
}

export interface ImageBlockProps {
  src: string;
  alt: string;
  uploadId: string | null;
  selected: boolean;
  editable: boolean;
  /** Incremented to request the alt-text popover (keyboard "A"). */
  altRequest: number;
  actions: ImageBlockActions;
}

function useUpload(id: string | null): UploadEntry | undefined {
  const [, force] = useState(0);
  // Entries are mutated in place (progress ticks), so re-render on every notification.
  useEffect(() => (id ? uploads.subscribe(id, () => force((n) => n + 1)) : undefined), [id]);
  return uploads.get(id);
}

function ToolButton({
  label,
  onClick,
  children,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      className={`ink-tool${danger ? ' danger' : ''}`}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}

function AltEditor({
  alt,
  open,
  onOpenChange,
  onSave,
  onClose,
  children,
}: {
  alt: string;
  open: boolean;
  onOpenChange(o: boolean): void;
  onSave(v: string): void;
  onClose(): void;
  children: ReactNode;
}) {
  const [value, setValue] = useState(alt);
  useEffect(() => {
    if (open) setValue(alt);
  }, [open, alt]);
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ink-popover"
          side="bottom"
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onClose();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSave(value.trim());
              onOpenChange(false);
            }}
          >
            <label className="ink-popover-label" htmlFor="ink-alt-input">
              Alt text
            </label>
            <input
              id="ink-alt-input"
              className="input ink-alt-input"
              value={value}
              autoFocus
              maxLength={500}
              placeholder="Describe the screenshot for screen readers and PDF tags"
              onChange={(e) => setValue(e.target.value)}
            />
            <div className="ink-popover-actions">
              <span className="ink-popover-hint">Enter to save · Esc to cancel</span>
              <button type="submit" className="btn btn-primary btn-sm">
                Save
              </button>
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Chip({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div className="ink-image-chip">
      <ImageOff size={18} aria-hidden="true" />
      <div className="ink-image-chip-text">
        <strong>{title}</strong>
        {detail && <span title={detail}>{detail}</span>}
      </div>
      <div className="ink-image-chip-actions">{children}</div>
    </div>
  );
}

function UploadView({ entry, actions }: { entry: UploadEntry; actions: ImageBlockActions }) {
  const ratio = entry.width && entry.height ? `${entry.width} / ${entry.height}` : '16 / 9';
  const failed = entry.status === 'error';
  return (
    <div
      className="ink-upload"
      data-status={entry.status}
      style={{ aspectRatio: ratio, width: entry.width ? `min(100%, ${entry.width}px)` : '100%' }}
    >
      <img className="ink-upload-preview" src={entry.previewUrl} alt="" draggable={false} />
      <div className="ink-upload-scrim" />
      {failed ? (
        <div className="ink-upload-error" role="alert">
          <span>{entry.error ?? 'Upload failed'}</span>
          <div className="ink-upload-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => actions.retry(entry.id)}>
              <RefreshCw size={14} /> Retry
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={actions.remove}>
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="ink-upload-status">
          <div
            className="ink-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(entry.progress * 100)}
            aria-label={`Uploading ${entry.name}`}
          >
            <div className="ink-progress-bar" style={{ transform: `scaleX(${Math.max(0.04, entry.progress)})` }} />
          </div>
          <button
            type="button"
            className="ink-tool"
            aria-label="Cancel upload"
            title="Cancel upload"
            onClick={() => actions.cancel(entry.id)}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

const WIDTH_PRESETS = [0.25, 0.5, 0.75, 1] as const;

/** Persist a new display width as an ordinary image revision (history + exports pick it up). */
async function saveWidth(dto: ImageDto, fraction: number | undefined) {
  const next = normalizeDisplayWidth(fraction);
  if (next === normalizeDisplayWidth(dto.edits.displayWidth)) return;
  const edits = { ...dto.edits };
  if (next === undefined) delete edits.displayWidth;
  else edits.displayWidth = next;
  try {
    setImage(await api.saveEdits(dto.id, edits, dto.rev));
  } catch (e) {
    toast.error('Couldn’t resize the image', { description: e instanceof Error ? e.message : undefined });
  }
}

function SizeMenu({ current, onPick }: { current: number; onPick: (f: number) => void }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="ink-tool"
          aria-label="Image size"
          title="Image size"
          onMouseDown={(e) => e.preventDefault()}
          data-testid="image-size"
        >
          <MoveHorizontal size={15} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ink-size-pop"
          side="bottom"
          align="end"
          sideOffset={6}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div role="group" aria-label="Image width">
            {WIDTH_PRESETS.map((f) => (
              <button
                key={f}
                type="button"
                className={`ink-size-opt${Math.abs(current - f) < 0.005 ? ' is-active' : ''}`}
                onClick={() => onPick(f)}
                data-testid={`image-size-${Math.round(f * 100)}`}
              >
                {Math.round(f * 100)}%
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function ImageBlock(p: ImageBlockProps) {
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const entry = useUpload(p.uploadId);
  const imageId = imageIdFromUrl(p.src);
  const q = useQuery({
    queryKey: keys.image(imageId ?? 'none'),
    queryFn: () => api.getImage(imageId!),
    enabled: !!imageId,
  });
  const [altOpen, setAltOpen] = useState(false);
  const lastAltRequest = useRef(p.altRequest);
  useEffect(() => {
    if (p.altRequest !== lastAltRequest.current) {
      lastAltRequest.current = p.altRequest;
      if (imageId && p.editable) setAltOpen(true);
    }
  }, [p.altRequest, imageId, p.editable]);

  // New block still uploading / failed.
  if (entry && entry.status !== 'done' && (entry.mode === 'insert' || !imageId)) {
    return <UploadView entry={entry} actions={p.actions} />;
  }
  // Placeholder whose upload state is gone (e.g. undo after reload of the upload registry).
  if (!p.src) {
    if (entry?.status === 'done' && entry.dto)
      return (
        <div className="ink-upload" style={{ aspectRatio: `${entry.width ?? 16} / ${entry.height ?? 9}` }}>
          <img className="ink-upload-preview" src={entry.previewUrl} alt="" />
        </div>
      );
    return <Chip title="Image upload was interrupted">{p.editable && <ChipActions actions={p.actions} />}</Chip>;
  }
  if (!imageId) {
    return (
      <Chip title="External image — not embedded" detail={p.src}>
        {p.editable && <ChipActions actions={p.actions} />}
      </Chip>
    );
  }
  if (q.isError) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return (
      <Chip title={notFound ? 'Image not found' : 'Couldn’t load image'} detail={p.src}>
        {!notFound && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void q.refetch()}>
            Retry
          </button>
        )}
        {p.editable && <ChipActions actions={p.actions} />}
      </Chip>
    );
  }
  const dto = q.data;
  if (!dto) return <div className="ink-image-skeleton" aria-busy="true" />;

  const vis = visibleRect(dto.edits, dto.width, dto.height);
  const replacing = entry && entry.status === 'uploading' && entry.mode === 'replace';

  const run = (label: string, fn: () => Promise<void>, ok: string) => {
    fn().then(
      () => toast.success(ok),
      (e: unknown) => toast.error(`Couldn’t ${label}`, { description: e instanceof Error ? e.message : undefined }),
    );
  };

  return (
    <div className="ink-image-ready" onDoubleClick={() => p.actions.openAnnotator(dto.id)}>
      <div
        className="ink-image-frame"
        ref={frameRef}
        style={{ width: `min(${(liveWidth ?? dto.edits.displayWidth ?? 1) * 100}%, ${vis.w}px)` }}
        data-width={Math.round((liveWidth ?? dto.edits.displayWidth ?? 1) * 100)}
      >
        <ShotView
          imageId={dto.id}
          rev={dto.rev}
          width={dto.width}
          height={dto.height}
          edits={dto.edits}
          hasAlpha={dto.hasAlpha}
          alt={p.alt}
          displayWidth={DISPLAY_WIDTH}
        />
        {replacing && (
          <div className="ink-replace-progress">
            <div className="ink-progress">
              <div className="ink-progress-bar" style={{ transform: `scaleX(${Math.max(0.04, entry.progress)})` }} />
            </div>
          </div>
        )}
        {p.editable && (
          <div
            className="ink-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize image"
            title="Drag to resize"
            data-testid="image-resize"
            onPointerDown={(e) => {
              const frame = frameRef.current;
              const col = frame?.parentElement;
              if (!frame || !col) return;
              e.preventDefault();
              e.stopPropagation();
              const target = e.currentTarget;
              target.setPointerCapture(e.pointerId);
              const colW = col.clientWidth;
              const centre = col.getBoundingClientRect().left + colW / 2;
              const maxFrac = Math.min(1, vis.w / colW);
              const fracAt = (x: number) =>
                Math.max(MIN_DISPLAY_WIDTH, Math.min(maxFrac, (2 * Math.abs(x - centre)) / colW));
              let last = fracAt(e.clientX);
              const move = (ev: PointerEvent) => {
                last = fracAt(ev.clientX);
                setLiveWidth(last);
              };
              const up = () => {
                target.removeEventListener('pointermove', move);
                target.removeEventListener('pointerup', up);
                target.removeEventListener('pointercancel', up);
                // Snap to the full column when dragged (nearly) to the edge.
                const f = last >= maxFrac - 0.01 ? (maxFrac >= 1 ? 1 : maxFrac) : last;
                void saveWidth(dto, f).finally(() => setLiveWidth(null));
              };
              target.addEventListener('pointermove', move);
              target.addEventListener('pointerup', up);
              target.addEventListener('pointercancel', up);
            }}
          />
        )}
        {!p.alt && p.editable && (
          <button
            type="button"
            className="ink-alt-badge"
            title="Add alt text"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              setAltOpen(true);
            }}
          >
            ALT
          </button>
        )}
        <div className={`ink-image-toolbar${altOpen ? ' is-open' : ''}`} role="toolbar" aria-label="Image actions">
          {p.editable && (
            <>
              <ToolButton label="Edit screenshot (Enter)" onClick={() => p.actions.openAnnotator(dto.id)}>
                <Pencil size={15} />
              </ToolButton>
              <SizeMenu
                current={dto.edits.displayWidth ?? 1}
                onPick={(f) => {
                  void saveWidth(dto, f);
                  p.actions.focusEditor();
                }}
              />
              <ToolButton label="Replace image" onClick={p.actions.replace}>
                <ImageUp size={15} />
              </ToolButton>
              <AltEditor
                alt={p.alt}
                open={altOpen}
                onOpenChange={setAltOpen}
                onSave={p.actions.setAlt}
                onClose={p.actions.focusEditor}
              >
                <button
                  type="button"
                  className={`ink-tool ink-tool-text${p.alt ? '' : ' warn'}`}
                  aria-label="Edit alt text (A)"
                  title="Alt text (A)"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  Alt
                </button>
              </AltEditor>
            </>
          )}
          <ToolButton label="Copy as PNG" onClick={() => run('copy the image', () => copyPng(dto), 'Image copied')}>
            <Copy size={15} />
          </ToolButton>
          <ToolButton
            label="Download PNG"
            onClick={() => run('download the image', () => downloadPng(dto, p.alt), 'Download started')}
          >
            <Download size={15} />
          </ToolButton>
          {p.editable && (
            <ToolButton label="Delete image" danger onClick={p.actions.remove}>
              <Trash2 size={15} />
            </ToolButton>
          )}
        </div>
      </div>
    </div>
  );
}

function ChipActions({ actions }: { actions: ImageBlockActions }) {
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={actions.replace}>
        Replace
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={actions.remove}>
        Remove
      </button>
    </>
  );
}
