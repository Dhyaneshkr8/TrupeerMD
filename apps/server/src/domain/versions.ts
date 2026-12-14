import crypto from 'node:crypto';
import { stableStringify } from '@truppermd/annotations';
import { findImages, rewriteImageUrls } from '@truppermd/markdown';
import { imageIdFromUrl, imageUrl, type DocumentDto, type VersionDto, type VersionReason, type VersionSummaryDto } from '@truppermd/shared';
import { nowIso, type DB } from '../db/index.ts';
import { sha256 } from '../storage/blobStore.ts';
import type { DocumentService } from './documents.ts';
import { notFound } from './errors.ts';
import type { ImageService } from './images.ts';

interface VersionRow {
  id: string;
  document_id: string;
  doc_rev: number;
  title: string;
  markdown: string;
  image_revs_json: string;
  content_hash: string;
  reason: VersionReason;
  label: string | null;
  description: string | null;
  created_at: string;
}

/** Notion-style cadence: snapshot after 2 min idle, or every 10 min during continuous activity. */
export const IDLE_SNAPSHOT_MS = 2 * 60_000;
export const ACTIVE_SNAPSHOT_MS = 10 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Reasons that thinning may drop. Named/restore/conflict/import points are kept forever. */
const THINNABLE: VersionReason[] = ['auto', 'image-edit'];

export class VersionService {
  constructor(
    private readonly db: DB,
    private readonly docs: DocumentService,
    private readonly images: ImageService,
  ) {}

  /** imageId -> rev for every server-hosted image referenced in the markdown. */
  imageRevs(documentId: string, markdown: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const ref of findImages(markdown)) {
      const id = imageIdFromUrl(ref.url);
      if (!id) continue;
      const rec = this.images.findRecord(id);
      if (rec && rec.documentId === documentId) out[id] = rec.rev;
    }
    return out;
  }

  private latest(documentId: string): VersionRow | undefined {
    return this.db
      .prepare('SELECT * FROM document_versions WHERE document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(documentId) as VersionRow | undefined;
  }

  /**
   * Capture the current document state. Unnamed snapshots identical to the latest version are skipped
   * (returns null) so history only contains real changes.
   */
  snapshot(
    documentId: string,
    reason: VersionReason,
    opts: { label?: string; description?: string; doc?: DocumentDto } = {},
  ): VersionSummaryDto | null {
    const doc = opts.doc ?? this.docs.get(documentId);
    const revs = this.imageRevs(documentId, doc.markdown);
    const hash = sha256(doc.markdown + '\u0000' + stableStringify(revs));
    const latest = this.latest(documentId);
    if (latest && latest.content_hash === hash && !opts.label && reason !== 'restore') return null;
    const id = crypto.randomUUID();
    // Strictly monotonic timestamps so ordering is stable even within one millisecond.
    let created = nowIso();
    if (latest && created <= latest.created_at) created = new Date(Date.parse(latest.created_at) + 1).toISOString();
    this.db
      .prepare(
        `INSERT INTO document_versions
         (id, document_id, doc_rev, title, markdown, image_revs_json, content_hash, reason, label, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        documentId,
        doc.rev,
        doc.title,
        doc.markdown,
        JSON.stringify(revs),
        hash,
        reason,
        opts.label ?? null,
        opts.description ?? null,
        created,
      );
    this.thin(documentId);
    return this.summary(this.row(id));
  }

  /** Called on save and by a periodic sweep. Implements the idle / active cadence. */
  maybeAutoSnapshot(documentId: string, now = Date.now()): VersionSummaryDto | null {
    const lastEdit = this.docs.lastEditAt(documentId);
    if (!lastEdit) return null;
    const editMs = Date.parse(lastEdit);
    const latest = this.latest(documentId);
    const latestMs = latest ? Date.parse(latest.created_at) : 0;
    if (editMs <= latestMs) return null; // nothing new since the last version
    const idle = now - editMs >= IDLE_SNAPSHOT_MS;
    const active = now - latestMs >= ACTIVE_SNAPSHOT_MS;
    if (!idle && !active) return null;
    return this.snapshot(documentId, 'auto');
  }

  /** Sweep all documents with pending edits. */
  sweep(now = Date.now()): number {
    // One query: only documents edited after their newest version can need a snapshot.
    const ids = this.db
      .prepare(
        `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND d.last_edit_at IS NOT NULL
         AND d.last_edit_at > COALESCE((SELECT MAX(v.created_at) FROM document_versions v WHERE v.document_id = d.id), '')`,
      )
      .all() as { id: string }[];
    let n = 0;
    for (const { id } of ids) if (this.maybeAutoSnapshot(id, now)) n++;
    return n;
  }

  /**
   * Retention: keep every snapshot from the last 24h, one per hour for 7 days, one per day after.
   * Only automatic snapshots are thinned; named versions and safety points are kept forever.
   */
  thin(documentId: string, now = Date.now()) {
    const rows = this.db
      .prepare(
        `SELECT id, created_at FROM document_versions WHERE document_id = ? AND reason IN (${THINNABLE.map(() => '?').join(',')})
         AND label IS NULL ORDER BY created_at DESC`,
      )
      .all(documentId, ...THINNABLE) as { id: string; created_at: string }[];
    const seen = new Set<string>();
    const drop: string[] = [];
    for (const r of rows) {
      const t = Date.parse(r.created_at);
      const age = now - t;
      if (age < DAY) continue;
      const bucket = age < 7 * DAY ? `h${Math.floor(t / HOUR)}` : `d${Math.floor(t / DAY)}`;
      if (seen.has(bucket)) drop.push(r.id);
      else seen.add(bucket);
    }
    const del = this.db.prepare('DELETE FROM document_versions WHERE id = ?');
    for (const id of drop) del.run(id);
  }

  private row(id: string): VersionRow {
    const row = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(id) as VersionRow | undefined;
    if (!row) throw notFound('Version');
    return row;
  }

  private summary(r: VersionRow): VersionSummaryDto {
    return {
      id: r.id,
      documentId: r.document_id,
      docRev: r.doc_rev,
      reason: r.reason,
      label: r.label,
      description: r.description,
      title: r.title,
      createdAt: r.created_at,
      imageCount: Object.keys(JSON.parse(r.image_revs_json) as object).length,
    };
  }

  list(documentId: string, limit = 200): VersionSummaryDto[] {
    const rows = this.db
      .prepare('SELECT * FROM document_versions WHERE document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(documentId, Math.min(Math.max(limit, 1), 1000)) as VersionRow[];
    return rows.map((r) => this.summary(r));
  }

  get(documentId: string, versionId: string): VersionDto {
    const r = this.row(versionId);
    if (r.document_id !== documentId) throw notFound('Version');
    const revs = JSON.parse(r.image_revs_json) as Record<string, number>;
    const images: VersionDto['images'] = {};
    for (const [id, rev] of Object.entries(revs)) {
      const rec = this.images.findRecord(id);
      if (!rec) continue;
      images[id] = { rev, edits: this.images.edits(id, rev), width: rec.width, height: rec.height };
    }
    return { ...this.summary(r), markdown: r.markdown, images };
  }

  /** Owning document of a version (404 if unknown). */
  documentOf(versionId: string): string {
    return this.row(versionId).document_id;
  }

  label(documentId: string, versionId: string, label: string | null, description?: string | null) {
    const r = this.row(versionId);
    if (r.document_id !== documentId) throw notFound('Version');
    this.db
      .prepare('UPDATE document_versions SET label = ?, description = ? WHERE id = ?')
      .run(label, description === undefined ? r.description : description, versionId);
    return this.summary(this.row(versionId));
  }

  /**
   * Figma-style restore: snapshot the current state first, then write the old state as a NEW head.
   * Image edits are restored by appending their old edits as new revisions (history stays linear).
   */
  restore(documentId: string, versionId: string): DocumentDto {
    return this.db
      .transaction(() => {
        const v = this.get(documentId, versionId);
        const current = this.docs.get(documentId);
        this.snapshot(documentId, 'pre-restore', { doc: current });
        for (const [id, img] of Object.entries(v.images)) {
          const rec = this.images.findRecord(id);
          if (!rec) continue;
          if (rec.rev === img.rev) continue;
          const now = this.images.edits(id, rec.rev);
          if (stableStringify(now) === stableStringify(img.edits)) continue;
          this.images.appendRevision(id, img.edits);
        }
        this.docs.write(documentId, v.markdown, current.rev + 1);
        const doc = this.docs.get(documentId);
        this.snapshot(documentId, 'restore', {
          doc,
          description: `Restored version from ${v.createdAt}`,
        });
        return doc;
      })
      .immediate();
  }

  /** Google-Docs "Make a copy": new document from the current head or a version, images cloned. */
  copy(documentId: string, versionId?: string): DocumentDto {
    return this.db
      .transaction(() => {
        const src = this.docs.get(documentId);
        const markdown = versionId ? this.get(documentId, versionId).markdown : src.markdown;
        const versionImages = versionId ? this.get(documentId, versionId).images : null;
        const copy = this.docs.create(markdown);
        const map = new Map<string, string>();
        for (const ref of findImages(markdown)) {
          const id = imageIdFromUrl(ref.url);
          if (!id || map.has(id)) continue;
          const rec = this.images.findRecord(id);
          if (!rec) continue;
          const edits = versionImages?.[id]?.edits;
          map.set(id, this.images.clone(id, copy.id, edits).id);
        }
        const rewritten = rewriteImageUrls(markdown, (url) => {
          const id = imageIdFromUrl(url);
          const next = id ? map.get(id) : undefined;
          return next ? imageUrl(next) : null;
        });
        // Title stays derived from content (first heading); the copy is told apart by its timestamp.
        this.docs.write(copy.id, rewritten, 1);
        const doc = this.docs.get(copy.id);
        this.snapshot(copy.id, 'import', { doc, description: `Copied from “${src.title}”` });
        return doc;
      })
      .immediate();
  }
}
