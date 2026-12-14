import type { SearchResponseDto, SearchResultDto, SearchSnippet } from '@truppermd/shared';
import type { DB } from '../db/index.ts';

const MAX_DOCS = 30;
const MAX_SNIPPETS = 3;
const CONTEXT = 48;
/** Counting stops here per document: a 1-character query over a huge file must not stall the API. */
const MAX_COUNTED = 1000;
/** Image links carry ids, not prose: never report matches inside them. */
const IMAGE_URL = /\]\(\/api\/images\/[^)\s]*\)/g;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Row {
  id: string;
  title: string;
  markdown: string;
  updated_at: string;
}

/**
 * Case-insensitive (Unicode-aware) phrase search over titles and markdown bodies.
 * A straight scan: at this app's scale (local documents) it is faster than maintaining an
 * index on every autosave, and it keeps substring semantics ("ann" finds "annotation").
 */
export class SearchService {
  constructor(private readonly db: DB) {}

  search(rawQuery: string): SearchResponseDto {
    const query = rawQuery.trim();
    if (!query) return { query, results: [], truncated: false };
    const re = new RegExp(escapeRegExp(query), 'giu');
    const titleRe = new RegExp(re.source, 'iu'); // non-global: .test() keeps no lastIndex state
    const ranked: { r: SearchResultDto; updated: string }[] = [];

    const rows = this.db
      .prepare('SELECT id, title, markdown, updated_at FROM documents WHERE deleted_at IS NULL')
      .iterate() as IterableIterator<Row>;
    for (const row of rows) {
      const titleMatch = titleRe.test(row.title);
      // Both lists are in ascending order, so one forward pointer replaces a scan per match.
      const skip = [...row.markdown.matchAll(IMAGE_URL)].map((m) => [m.index!, m.index! + m[0].length] as const);
      let s = 0;
      const snippets: SearchSnippet[] = [];
      let count = 0;
      for (const m of row.markdown.matchAll(re)) {
        const at = m.index!;
        while (s < skip.length && skip[s]![1] <= at) s++;
        if (s < skip.length && at >= skip[s]![0]) continue;
        if (++count >= MAX_COUNTED) break;
        if (snippets.length >= MAX_SNIPPETS) continue;
        const lineStart = row.markdown.lastIndexOf('\n', at - 1) + 1;
        let lineEnd = row.markdown.indexOf('\n', at);
        if (lineEnd < 0) lineEnd = row.markdown.length;
        const from = Math.max(lineStart, at - CONTEXT);
        const to = Math.min(lineEnd, at + m[0].length + CONTEXT);
        snippets.push({
          line: row.markdown.slice(0, at).split('\n').length,
          before: (from > lineStart ? '…' : '') + row.markdown.slice(from, at),
          match: m[0],
          after: row.markdown.slice(at + m[0].length, to) + (to < lineEnd ? '…' : ''),
        });
      }
      if (!titleMatch && count === 0) continue;
      ranked.push({ r: { documentId: row.id, title: row.title, titleMatch, count, snippets }, updated: row.updated_at });
    }
    ranked.sort(
      (a, b) =>
        Number(b.r.titleMatch) - Number(a.r.titleMatch) ||
        b.r.count - a.r.count ||
        b.updated.localeCompare(a.updated) ||
        a.r.documentId.localeCompare(b.r.documentId),
    );
    return { query, results: ranked.slice(0, MAX_DOCS).map((x) => x.r), truncated: ranked.length > MAX_DOCS };
  }
}
