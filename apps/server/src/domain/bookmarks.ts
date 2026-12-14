import crypto from 'node:crypto';
import type { BookmarkGroupDto, BookmarksDto } from '@truppermd/shared';
import { nowIso, type DB } from '../db/index.ts';
import { notFound } from './errors.ts';

/** Bookmarks: a document is bookmarked at most once, at the top level or inside one group. */
export class BookmarkService {
  constructor(private readonly db: DB) {}

  list(): BookmarksDto {
    const groups = this.db
      .prepare('SELECT id, name, position FROM bookmark_groups ORDER BY position, created_at')
      .all() as BookmarkGroupDto[];
    const bookmarks = this.db
      .prepare(
        `SELECT b.document_id AS documentId, b.group_id AS groupId, b.position AS position
           FROM bookmarks b JOIN documents d ON d.id = b.document_id
          WHERE d.deleted_at IS NULL
          ORDER BY b.position, b.created_at`,
      )
      .all() as BookmarksDto['bookmarks'];
    return { groups, bookmarks };
  }

  private nextPosition(table: 'bookmarks' | 'bookmark_groups', groupId?: string | null): number {
    const row =
      table === 'bookmark_groups'
        ? this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM bookmark_groups').get()
        : this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM bookmarks WHERE group_id IS ?').get(groupId ?? null);
    return (row as { n: number }).n;
  }

  /** Bookmark a document, or move an existing bookmark to another group (or the top level). */
  set(documentId: string, groupId: string | null) {
    this.db
      .transaction(() => {
        const doc = this.db.prepare('SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL').get(documentId);
        if (!doc) throw notFound('Document');
        if (groupId && !this.db.prepare('SELECT 1 FROM bookmark_groups WHERE id = ?').get(groupId)) throw notFound('Bookmark group');
        const existing = this.db.prepare('SELECT group_id FROM bookmarks WHERE document_id = ?').get(documentId) as
          | { group_id: string | null }
          | undefined;
        if (existing && existing.group_id === groupId) return;
        const position = this.nextPosition('bookmarks', groupId);
        if (existing) this.db.prepare('UPDATE bookmarks SET group_id = ?, position = ? WHERE document_id = ?').run(groupId, position, documentId);
        else this.db.prepare('INSERT INTO bookmarks (document_id, group_id, position, created_at) VALUES (?, ?, ?, ?)').run(documentId, groupId, position, nowIso());
      })
      .immediate();
    return this.list();
  }

  remove(documentId: string) {
    this.db.prepare('DELETE FROM bookmarks WHERE document_id = ?').run(documentId);
    return this.list();
  }

  createGroup(name: string): BookmarkGroupDto {
    const group = { id: crypto.randomUUID(), name: name.trim(), position: this.nextPosition('bookmark_groups') };
    this.db
      .prepare('INSERT INTO bookmark_groups (id, name, position, created_at) VALUES (?, ?, ?, ?)')
      .run(group.id, group.name, group.position, nowIso());
    return group;
  }

  renameGroup(id: string, name: string): BookmarkGroupDto {
    const res = this.db.prepare('UPDATE bookmark_groups SET name = ? WHERE id = ?').run(name.trim(), id);
    if (!res.changes) throw notFound('Bookmark group');
    return this.db.prepare('SELECT id, name, position FROM bookmark_groups WHERE id = ?').get(id) as BookmarkGroupDto;
  }

  /** The group goes away; its bookmarks stay, moved to the top level. */
  deleteGroup(id: string) {
    this.db
      .transaction(() => {
        const base = this.nextPosition('bookmarks', null);
        const members = this.db.prepare('SELECT document_id FROM bookmarks WHERE group_id = ? ORDER BY position').all(id) as { document_id: string }[];
        const move = this.db.prepare('UPDATE bookmarks SET group_id = NULL, position = ? WHERE document_id = ?');
        members.forEach((m, i) => move.run(base + i, m.document_id));
        if (!this.db.prepare('DELETE FROM bookmark_groups WHERE id = ?').run(id).changes) throw notFound('Bookmark group');
      })
      .immediate();
    return this.list();
  }
}
