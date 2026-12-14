import { overlaySvg } from '@truppermd/annotations';
import { imageRenderUrl, visibleRect, type ImageDto } from '@truppermd/shared';

/** Error tagged with the pipeline stage that failed (Notion-style staged copy pipeline). */
export class StageError extends Error {
  constructor(
    readonly stage: 'fetch' | 'decode' | 'compose' | 'encode' | 'clipboard',
    message: string,
  ) {
    super(message);
  }
}

const MAX_PIXELS = 40_000_000;

async function fetchRaster(dto: ImageDto): Promise<Blob> {
  const url = imageRenderUrl(dto.id, dto.rev);
  let res: Response | null = null;
  try {
    res = await fetch(url);
  } catch {
    res = null;
  }
  // One no-cache retry: a stale or interrupted cache entry is the usual culprit.
  if (!res || !res.ok) res = await fetch(url, { cache: 'reload' }).catch(() => null);
  if (!res || !res.ok) throw new StageError('fetch', 'Couldn’t download the image');
  return res.blob();
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('load failed'));
    img.src = src;
  });
}

/**
 * The screenshot exactly as it prints: server base raster (crop + redaction baked) with the
 * vector overlay composited on top, as a PNG blob.
 */
export async function renderPng(dto: ImageDto): Promise<Blob> {
  const raster = await fetchRaster(dto);
  const vis = visibleRect(dto.edits, dto.width, dto.height);
  if (!dto.edits.annotations.length && raster.type === 'image/png') return raster;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(raster);
  } catch {
    throw new StageError('decode', 'Couldn’t read the image');
  }
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (vis.w * vis.h)));
  const w = Math.max(1, Math.round(vis.w * scale));
  const h = Math.max(1, Math.round(vis.h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  if (!g) {
    bitmap.close();
    throw new StageError('compose', 'Canvas is unavailable');
  }
  g.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  if (dto.edits.annotations.length) {
    const svg = overlaySvg(dto.edits, dto.width, dto.height).replace('<svg ', `<svg width="${w}" height="${h}" `);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      g.drawImage(await loadImage(url), 0, 0, w, h);
    } catch {
      throw new StageError('compose', 'Couldn’t draw the annotations');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!out) throw new StageError('encode', 'Couldn’t encode the PNG');
  return out;
}

export async function copyPng(dto: ImageDto): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new StageError('clipboard', 'Copying images isn’t supported in this browser');
  }
  // Passing the promise keeps the user-activation alive in Safari while we render.
  const item = new ClipboardItem({ 'image/png': renderPng(dto) });
  try {
    await navigator.clipboard.write([item]);
  } catch (e) {
    if (e instanceof StageError) throw e;
    throw new StageError('clipboard', 'Clipboard access was blocked');
  }
}

function safeFileName(alt: string, id: string): string {
  const base = alt
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return `${base || `image-${id.slice(0, 8)}`}.png`;
}

export async function downloadPng(dto: ImageDto, alt: string): Promise<void> {
  const blob = await renderPng(dto);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(alt, dto.id);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
