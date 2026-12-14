import { useEffect, useState } from 'react';
import { stableStringify } from '@truppermd/annotations';
import type { RedactAnnotation } from '@truppermd/shared';
import { api } from '../api/client.ts';
import type { AnnotatorStore } from './store.ts';

export interface RedactionPreview {
  url: string;
  /** stableStringify of every redaction baked into this raster. */
  baked: Set<string>;
}

const redactionsOf = (s: ReturnType<AnnotatorStore['getState']>) =>
  s.hist.present.annotations.filter((a): a is RedactAnnotation => a.type === 'redact');

/**
 * Server-baked redaction preview for the committed edits: the exact pixels export will produce
 * (seeded pixelate / secure blur / blackout). Debounced 250 ms, cancelled on change, cached by key.
 * Redactions that changed since the last raster are shown with instant CSS feedback by the stage.
 */
export function useRedactionPreview(store: AnnotatorStore, enabled: boolean): RedactionPreview | null {
  const [preview, setPreview] = useState<RedactionPreview | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const cache = new Map<string, string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    let lastKey = '';
    let disposed = false;

    const show = (url: string, list: RedactAnnotation[]) => {
      if (!disposed) setPreview({ url, baked: new Set(list.map((r) => stableStringify(r))) });
    };

    const run = () => {
      const s = store.getState();
      const list = redactionsOf(s);
      const key = stableStringify(list);
      if (key === lastKey) return;
      lastKey = key;
      clearTimeout(timer);
      ctrl?.abort();
      if (!list.length) {
        setPreview(null);
        return;
      }
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key); // refresh recency: eviction below drops the least recently USED raster
        cache.set(key, hit);
        show(hit, list);
        return;
      }
      timer = setTimeout(async () => {
        ctrl = new AbortController();
        const c = ctrl;
        try {
          const blob = await api.previewEdits(
            s.imageId,
            { version: 2, crop: null, annotations: list },
            Math.min(s.imgW, 2560),
            c.signal,
          );
          if (c.signal.aborted || disposed) return;
          const url = URL.createObjectURL(blob);
          cache.set(key, url);
          // Keep memory bounded on long sessions (each raster can be several MB decoded).
          while (cache.size > 12) {
            const [oldKey, oldUrl] = cache.entries().next().value as [string, string];
            cache.delete(oldKey);
            setTimeout(() => URL.revokeObjectURL(oldUrl), 1000);
          }
          // Decode before swapping so the layer never flashes.
          const img = new Image();
          img.src = url;
          await img.decode().catch(() => undefined);
          if (!c.signal.aborted && stableStringify(redactionsOf(store.getState())) === key) show(url, list);
        } catch {
          // Aborted or offline: the CSS feedback stays visible. Forget the key so the next change
          // (or the next run for the same redactions) tries again instead of being skipped.
          if (lastKey === key) lastKey = '';
        }
      }, 250);
    };

    run();
    const unsub = store.subscribe((s, prev) => {
      if (s.hist.present !== prev.hist.present) run();
    });
    return () => {
      disposed = true;
      unsub();
      clearTimeout(timer);
      ctrl?.abort();
      // Revoke after the layer has unmounted.
      setTimeout(() => cache.forEach((u) => URL.revokeObjectURL(u)), 0);
    };
  }, [store, enabled]);

  return preview;
}
