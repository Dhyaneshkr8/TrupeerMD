import type { RootContent } from 'mdast';
import { diffArrays } from 'diff';
import { describeEditsChange } from '@truppermd/annotations';
import { parseMarkdown } from '@truppermd/markdown';
import type { VersionDto, VersionReason, VersionSummaryDto } from '@truppermd/shared';

/* ---------- labels & time ---------- */

export const REASON_LABEL: Record<VersionReason, string> = {
  auto: 'Auto',
  'image-edit': 'Image edit',
  import: 'Imported',
  'pre-restore': 'Before restore',
  restore: 'Restored',
  manual: 'Named',
  conflict: 'Conflict save',
};

const MIN = 60_000;
const SESSION_GAP_MS = 30 * MIN;

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' });

function startOfDay(t: number) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today", "Yesterday", "Dec 3" or "Dec 3, 2025". */
export function dayLabel(t: number, now = Date.now()): string {
  const diffDays = Math.round((startOfDay(now) - startOfDay(t)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return new Date(t).getFullYear() === new Date(now).getFullYear() ? dayFmt.format(t) : dayYearFmt.format(t);
}

/** "Today 2:14 PM". */
export function absoluteTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  return `${dayLabel(t, now)} ${timeFmt.format(t)}`;
}

export function fullTime(iso: string): string {
  return fullFmt.format(Date.parse(iso));
}

/** "Just now", "12 min ago", else absolute. */
export function relativeTime(iso: string, now = Date.now()): string {
  const d = now - Date.parse(iso);
  if (d < 45_000) return 'Just now';
  if (d < 60 * MIN) return `${Math.max(1, Math.round(d / MIN))} min ago`;
  return absoluteTime(iso, now);
}

/* ---------- session grouping (Google Docs) ---------- */

export interface VersionGroup {
  key: string;
  versions: VersionSummaryDto[];
  /** "Today 2:14 – 3:02 PM" */
  label: string;
}

/** Versions arrive newest first; a gap > 30 min between neighbours starts a new session. */
export function groupSessions(versions: VersionSummaryDto[], now = Date.now()): VersionGroup[] {
  const groups: VersionSummaryDto[][] = [];
  let prev: number | null = null;
  for (const v of versions) {
    const t = Date.parse(v.createdAt);
    if (prev === null || prev - t > SESSION_GAP_MS) groups.push([]);
    groups[groups.length - 1]!.push(v);
    prev = t;
  }
  return groups.map((vs) => {
    const newest = Date.parse(vs[0]!.createdAt);
    const oldest = Date.parse(vs[vs.length - 1]!.createdAt);
    let label: string;
    if (vs.length === 1 || newest - oldest < MIN) label = `${dayLabel(newest, now)} ${timeFmt.format(newest)}`;
    else if (dayLabel(newest, now) === dayLabel(oldest, now))
      label = `${dayLabel(newest, now)} ${timeFmt.format(oldest)} – ${timeFmt.format(newest)}`;
    else
      label = `${dayLabel(oldest, now)} ${timeFmt.format(oldest)} – ${dayLabel(newest, now)} ${timeFmt.format(newest)}`;
    // Keyed by the OLDEST version: new edits land on top of the newest session, so its key (and the
    // expanded/collapsed state attached to it) stays put instead of changing on every save.
    return { key: vs[vs.length - 1]!.id, versions: vs, label };
  });
}

/* ---------- block diff (Notion) ---------- */

export type ImageMap = VersionDto['images'];

export interface DiffBlock {
  key: string;
  kind: 'same' | 'added' | 'removed';
  node: RootContent;
  /** Which image map to render this block's screenshots with. */
  images: ImageMap;
}

interface Block {
  node: RootContent;
  source: string;
}

const blockCache = new Map<string, Block[]>();

/** Top-level blocks with their exact source text (the diff unit). */
function blocksOf(markdown: string): Block[] {
  const hit = blockCache.get(markdown);
  if (hit) return hit;
  const tree = parseMarkdown(markdown);
  const out: Block[] = [];
  for (const node of tree.children) {
    const s = node.position?.start.offset;
    const e = node.position?.end.offset;
    if (node.type === 'definition') continue;
    out.push({ node, source: s !== undefined && e !== undefined ? markdown.slice(s, e).trim() : JSON.stringify(node) });
  }
  if (blockCache.size > 40) blockCache.clear();
  blockCache.set(markdown, out);
  return out;
}

export function plainBlocks(v: VersionDto): DiffBlock[] {
  return blocksOf(v.markdown).map((b, i) => ({ key: `s${i}`, kind: 'same', node: b.node, images: v.images }));
}

/** Block-level diff from `before` (older) to `after` (the version being viewed). */
export function diffBlocks(before: VersionDto, after: VersionDto): DiffBlock[] {
  const a = blocksOf(before.markdown);
  const b = blocksOf(after.markdown);
  const parts = diffArrays(
    a.map((x) => x.source),
    b.map((x) => x.source),
  );
  const out: DiffBlock[] = [];
  let ia = 0;
  let ib = 0;
  for (const p of parts) {
    for (let k = 0; k < p.count!; k++) {
      if (p.removed) {
        out.push({ key: `r${ia}`, kind: 'removed', node: a[ia]!.node, images: before.images });
        ia++;
      } else if (p.added) {
        out.push({ key: `a${ib}`, kind: 'added', node: b[ib]!.node, images: after.images });
        ib++;
      } else {
        out.push({ key: `s${ib}`, kind: 'same', node: b[ib]!.node, images: after.images });
        ia++;
        ib++;
      }
    }
  }
  return out;
}

export interface ChangeSummary {
  added: number;
  removed: number;
  /** imageId -> human-readable change strings ("+2 annotations", "crop adjusted"). */
  images: Record<string, string[]>;
}

export function summarize(before: VersionDto, after: VersionDto): ChangeSummary {
  const parts = diffArrays(
    blocksOf(before.markdown).map((x) => x.source),
    blocksOf(after.markdown).map((x) => x.source),
  );
  let added = 0;
  let removed = 0;
  for (const p of parts) {
    if (p.added) added += p.count!;
    else if (p.removed) removed += p.count!;
  }
  return { added, removed, images: imageChanges(before.images, after.images) };
}

export function imageChanges(before: ImageMap, after: ImageMap): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, img] of Object.entries(after)) {
    const prev = before[id];
    if (!prev || prev.rev === img.rev) continue;
    const changes = describeEditsChange(prev.edits, img.edits);
    if (changes.length) out[id] = changes;
  }
  return out;
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
