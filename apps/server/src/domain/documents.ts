import crypto from 'node:crypto';
import type { DocumentDto, DocumentSummary } from '@truppermd/shared';
import { extractTitle } from '@truppermd/markdown';
import { nowIso, type DB } from '../db/index.ts';
import { conflict, notFound } from './errors.ts';

const MAX_NAME = 120;

interface DocumentRow {
  id: string;
  title: string;
  markdown: string;
  rev: number;
  created_at: string;
  updated_at: string;
  last_edit_at: string | null;
}

const toDto = (r: DocumentRow): DocumentDto => ({
  id: r.id,
  title: r.title,
  markdown: r.markdown,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class DocumentService {
  constructor(private readonly db: DB) {}

  list(): DocumentSummary[] {
    const rows = this.db
      .prepare('SELECT id, title, rev, updated_at FROM documents WHERE deleted_at IS NULL ORDER BY updated_at DESC, id')
      .all() as Pick<DocumentRow, 'id' | 'title' | 'rev' | 'updated_at'>[];
    return rows.map((r) => ({ id: r.id, title: r.title, rev: r.rev, updatedAt: r.updated_at }));
  }

  find(id: string): DocumentDto | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(id) as
      | DocumentRow
      | undefined;
    return row ? toDto(row) : null;
  }

  get(id: string): DocumentDto {
    const doc = this.find(id);
    if (!doc) throw notFound('Document');
    return doc;
  }

  lastEditAt(id: string): string | null {
    const row = this.db.prepare('SELECT last_edit_at FROM documents WHERE id = ?').get(id) as
      | { last_edit_at: string | null }
      | undefined;
    return row?.last_edit_at ?? null;
  }

  create(markdown: string): DocumentDto {
    const id = crypto.randomUUID();
    const now = nowIso();
    this.db
      .prepare(
        'INSERT INTO documents (id, title, markdown, rev, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
      )
      .run(id, extractTitle(markdown), markdown, now, now);
    return this.get(id);
  }

  /**
   * Optimistic concurrency: the client must send the revision it edited. A stale baseRev means
   * another tab/session saved in between — we refuse rather than silently overwrite.
   * `onForce` lets the caller preserve the other state (as a version) before a forced write.
   */
  save(id: string, markdown: string, baseRev: number, force = false, onForce?: () => void): DocumentDto {
    return this.db
      .transaction(() => {
        const current = this.get(id);
        if (current.rev !== baseRev) {
          if (!force) throw conflict('Document was changed elsewhere', { current });
          onForce?.();
        }
        if (current.markdown === markdown) return current;
        this.write(id, markdown, current.rev + 1, true);
        return this.get(id);
      })
      .immediate();
  }

  /** Unconditional write at a given revision (used inside restore / import transactions). */
  write(id: string, markdown: string, rev: number, userEdit = false) {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE documents SET markdown = ?, title = COALESCE(custom_title, ?), rev = ?, updated_at = ?,
         last_edit_at = CASE WHEN ? THEN ? ELSE last_edit_at END WHERE id = ?`,
      )
      .run(markdown, extractTitle(markdown), rev, now, userEdit ? 1 : 0, now, id);
  }

  /**
   * Give the document a name of its own (like a file name), or clear it (null / blank) to follow
   * the first heading again. Never touches the markdown, rev or updated_at: no save conflicts,
   * and the sidebar order stays put.
   */
  rename(id: string, name: string | null): DocumentDto {
    const custom = (name ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    const current = this.get(id);
    const title = custom || extractTitle(current.markdown);
    this.db.prepare('UPDATE documents SET custom_title = ?, title = ? WHERE id = ?').run(custom || null, title, id);
    return this.get(id);
  }

  /** Record a user edit that does not change markdown (e.g. an image edit) for snapshot cadence. */
  touch(id: string) {
    this.db.prepare('UPDATE documents SET last_edit_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), id);
  }

  softDelete(id: string) {
    const res = this.db
      .prepare('UPDATE documents SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(nowIso(), id);
    if (res.changes === 0) throw notFound('Document');
  }

  restoreDeleted(id: string) {
    const res = this.db.prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(id);
    if (res.changes === 0) throw notFound('Document');
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n;
  }
}
