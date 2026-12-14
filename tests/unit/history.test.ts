import { describe, expect, it } from 'vitest';
import type { VersionDto, VersionSummaryDto } from '@truppermd/shared';
import { EMPTY_EDITS } from '@truppermd/shared';
import { dayLabel, diffBlocks, groupSessions, imageChanges, plural, relativeTime, summarize } from '../../apps/web/src/history/model.ts';
import { pickUndoTarget } from '../../apps/web/src/history/undoTarget.ts';
import { safeHref } from '../../apps/web/src/history/safeHref.ts';

const MIN = 60_000;
const NOW = Date.parse('2026-03-15T12:00:00');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const summary = (id: string, msAgo: number, over: Partial<VersionSummaryDto> = {}): VersionSummaryDto => ({
  id,
  documentId: 'd1',
  docRev: 1,
  reason: 'auto',
  label: null,
  description: null,
  title: 'T',
  createdAt: iso(msAgo),
  imageCount: 0,
  ...over,
});
const version = (id: string, markdown: string, images: VersionDto['images'] = {}): VersionDto => ({ ...summary(id, 0), markdown, images });

describe('groupSessions', () => {
  it('splits sessions on a gap over 30 minutes, newest first', () => {
    const vs = [summary('a', 1 * MIN), summary('b', 10 * MIN), summary('c', 41 * MIN), summary('d', 50 * MIN)];
    const groups = groupSessions(vs, NOW);
    expect(groups.map((g) => g.versions.map((v) => v.id))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('keeps versions exactly 30 minutes apart in one session', () => {
    const groups = groupSessions([summary('a', 0), summary('b', 30 * MIN)], NOW);
    expect(groups).toHaveLength(1);
  });

  it('keys a session by its oldest version so the key survives new saves on top', () => {
    const before = groupSessions([summary('b', 10 * MIN), summary('c', 20 * MIN)], NOW);
    const after = groupSessions([summary('new', MIN), summary('b', 10 * MIN), summary('c', 20 * MIN)], NOW);
    expect(before[0]!.key).toBe('c');
    expect(after[0]!.key).toBe('c');
  });

  it('labels single versions with a time and longer sessions with a range', () => {
    const [single] = groupSessions([summary('a', 0)], NOW);
    expect(single!.label).toMatch(/^Today /);
    const [range] = groupSessions([summary('a', 0), summary('b', 20 * MIN)], NOW);
    expect(range!.label).toContain('–');
  });

  it('returns nothing for an empty list', () => {
    expect(groupSessions([], NOW)).toEqual([]);
  });
});

describe('dayLabel / relativeTime', () => {
  it('names today and yesterday, then dates', () => {
    expect(dayLabel(NOW, NOW)).toBe('Today');
    expect(dayLabel(NOW - 24 * 60 * MIN, NOW)).toBe('Yesterday');
    expect(dayLabel(NOW - 10 * 24 * 60 * MIN, NOW)).toMatch(/Mar/);
  });
  it('adds the year only when it differs from the current one', () => {
    const lastYear = Date.parse('2025-12-03T12:00:00');
    expect(dayLabel(lastYear, NOW)).toContain('2025');
    expect(dayLabel(Date.parse('2026-01-03T12:00:00'), NOW)).not.toContain('2026');
  });
  it('handles a year boundary (Dec 31 vs Jan 1 is "Yesterday")', () => {
    const jan1 = Date.parse('2026-01-01T09:00:00');
    expect(dayLabel(Date.parse('2025-12-31T23:00:00'), jan1)).toBe('Yesterday');
  });
  it('says "Just now", then minutes, then falls back to an absolute time', () => {
    expect(relativeTime(iso(10_000), NOW)).toBe('Just now');
    expect(relativeTime(iso(5 * MIN), NOW)).toBe('5 min ago');
    expect(relativeTime(iso(3 * 60 * MIN), NOW)).toMatch(/^Today /);
  });
});

describe('diffBlocks / summarize', () => {
  const a = version('a', '# Title\n\nOne\n\nTwo\n');
  const b = version('b', '# Title\n\nOne changed\n\nTwo\n\nThree\n');

  it('marks same, removed and added blocks with unique keys', () => {
    const d = diffBlocks(a, b);
    expect(d.map((x) => x.kind)).toEqual(['same', 'removed', 'added', 'same', 'added']);
    expect(new Set(d.map((x) => x.key)).size).toBe(d.length);
  });

  it('counts added and removed blocks', () => {
    const s = summarize(a, b);
    expect(s.added).toBe(2);
    expect(s.removed).toBe(1);
  });

  it('reports no change for identical markdown', () => {
    const s = summarize(a, version('c', a.markdown));
    expect(s).toMatchObject({ added: 0, removed: 0, images: {} });
  });
});

describe('imageChanges', () => {
  const img = (rev: number, annotations: number) => ({
    rev,
    width: 100,
    height: 100,
    edits: {
      ...EMPTY_EDITS,
      annotations: Array.from({ length: annotations }, (_, i) => ({
        id: `ann-${i}`,
        type: 'rect' as const,
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        stroke: '#ff0000',
        strokeWidth: 2,
        fill: null,
      })),
    },
  });

  it('ignores unchanged revisions and unknown images', () => {
    expect(imageChanges({ i1: img(1, 0) }, { i1: img(1, 0) })).toEqual({});
    expect(imageChanges({}, { i1: img(1, 1) })).toEqual({});
  });

  it('describes edits made between revisions', () => {
    const out = imageChanges({ i1: img(1, 0) }, { i1: img(2, 2) });
    expect(Object.keys(out)).toEqual(['i1']);
    expect(out.i1!.length).toBeGreaterThan(0);
  });
});

describe('plural', () => {
  it('pluralises', () => {
    expect(plural(1, 'block')).toBe('1 block');
    expect(plural(2, 'block')).toBe('2 blocks');
    expect(plural(0, 'block')).toBe('0 blocks');
  });
});

describe('safeHref', () => {
  it('allows http(s), mailto, anchors and same-site paths', () => {
    for (const u of ['https://a.com', 'http://a.com/x', 'mailto:a@b.c', '#top', '/docs/x']) expect(safeHref(u)).toBe(u);
  });
  it('blocks script, data, protocol-relative and bare schemes', () => {
    for (const u of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', '//evil.com', 'file:///etc/passwd', 'vbscript:x'])
      expect(safeHref(u)).toBeUndefined();
  });
});

describe('pickUndoTarget', () => {
  it('picks the pre-restore checkpoint the restore created', () => {
    const before = [summary('h', 5 * MIN), summary('g', 9 * MIN)];
    const after = [summary('r', 0, { reason: 'restore' }), summary('p', 0, { reason: 'pre-restore' }), ...before];
    expect(pickUndoTarget(before, after)?.id).toBe('p');
  });

  it('falls back to the previous head when the server deduped the checkpoint', () => {
    const before = [summary('h', 5 * MIN)];
    const after = [summary('r', 0, { reason: 'restore' }), ...before];
    expect(pickUndoTarget(before, after)?.id).toBe('h');
  });

  it('ignores an old pre-restore from an earlier restore, even if the previous head was thinned away', () => {
    const oldCheckpoint = summary('old', 60 * MIN, { reason: 'pre-restore' });
    const before = [summary('h', 5 * MIN), oldCheckpoint];
    const after = [summary('r', 0, { reason: 'restore' }), oldCheckpoint]; // 'h' thinned away
    expect(pickUndoTarget(before, after)).toBeUndefined();
  });

  it('offers no Undo when nothing can be identified', () => {
    expect(pickUndoTarget([], [])).toBeUndefined();
  });
});
