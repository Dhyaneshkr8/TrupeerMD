import crypto from 'node:crypto';
import fs from 'node:fs';
import { stableStringify } from '@truppermd/annotations';
import { findImages } from '@truppermd/markdown';
import {
  imageIdFromUrl,
  type ExportJobDto,
  type ExportStatus,
  type ExportWarning,
  type ImageEdits,
  type PageSize,
} from '@truppermd/shared';
import { nowIso, type DB } from '../db/index.ts';
import { sha256 } from '../storage/blobStore.ts';
import type { DocumentService } from './documents.ts';
import { AppError, conflict, notFound } from './errors.ts';
import type { ImageService } from './images.ts';

/** Bump when print output changes so identical snapshots are not served stale PDFs. */
const RENDERER_VERSION = 'print-v2';
export const LEASE_MS = 90_000;
export const MAX_ATTEMPTS = 3;

export interface SnapshotImage {
  blobSha: string;
  mime: string;
  width: number;
  height: number;
  hasAlpha: boolean;
  rev: number;
  edits: ImageEdits;
}

/** Everything the renderer needs, frozen at request time. Editing after this never changes the PDF. */
export interface ExportSnapshot {
  documentId: string;
  docRev: number;
  title: string;
  markdown: string;
  pageSize: PageSize;
  /** Only present when a page range was requested, so full-document hashes are unchanged. */
  pages?: string;
  createdAt: string;
  images: Record<string, SnapshotImage>;
  rendererVersion: string;
}

export const snapshotHash = (s: ExportSnapshot) => sha256(stableStringify(s));

interface JobRow {
  id: string;
  document_id: string;
  doc_rev: number;
  snapshot_hash: string;
  /** Pulled out of the snapshot in SQL so listing jobs never parses whole documents. */
  snap_title: string | null;
  snap_pages: string | null;
  page_size: PageSize;
  status: ExportStatus;
  attempts: number;
  error: string | null;
  file_path: string | null;
  bytes: number | null;
  page_count: number | null;
  lease_until: number | null;
  worker_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  run_after: number;
  warnings_json: string;
}

/** Every column except the (large) snapshot; title and page range come from json_extract. */
const JOB_COLUMNS = `id, document_id, doc_rev, snapshot_hash, page_size, status, attempts, error, file_path, bytes,
  page_count, lease_until, worker_id, created_at, started_at, finished_at, run_after, warnings_json,
  json_extract(snapshot_json, '$.title') AS snap_title, json_extract(snapshot_json, '$.pages') AS snap_pages`;

export interface ClaimedJob {
  id: string;
  attempts: number;
  snapshot: ExportSnapshot;
  hash: string;
}

export class ExportService {
  constructor(
    private readonly db: DB,
    private readonly docs: DocumentService,
    private readonly images: ImageService,
    private readonly maxQueued: number,
  ) {}

  buildSnapshot(documentId: string, pageSize: PageSize, rev?: number, pages?: string | null): ExportSnapshot {
    const doc = this.docs.get(documentId);
    if (rev !== undefined && rev !== doc.rev) {
      throw conflict('The document changed since this export was requested; save and retry', { current: doc.rev });
    }
    const images: Record<string, SnapshotImage> = {};
    for (const ref of findImages(doc.markdown)) {
      const id = imageIdFromUrl(ref.url);
      if (!id || images[id]) continue;
      const rec = this.images.findRecord(id);
      if (!rec) continue;
      images[id] = {
        blobSha: rec.blobSha,
        mime: rec.mime,
        width: rec.width,
        height: rec.height,
        hasAlpha: rec.hasAlpha,
        rev: rec.rev,
        edits: this.images.edits(id, rec.rev),
      };
    }
    return {
      documentId,
      docRev: doc.rev,
      title: doc.title,
      markdown: doc.markdown,
      pageSize,
      ...(pages ? { pages } : {}),
      // The document's creation time — not "now" — so repeated exports are byte-identical.
      createdAt: doc.createdAt,
      images,
      rendererVersion: RENDERER_VERSION,
    };
  }

  /** Enqueue (or reuse) an export for the exact current state. */
  request(documentId: string, pageSize: PageSize, rev?: number, pages?: string | null): ExportJobDto {
    return this.db
      .transaction(() => {
        const snapshot = this.buildSnapshot(documentId, pageSize, rev, pages);
        const hash = snapshotHash(snapshot);
        const existing = this.reusable(hash);
        if (existing) return this.dto(existing);
        const { n } = this.db
          .prepare("SELECT COUNT(*) AS n FROM export_jobs WHERE status IN ('queued','running')")
          .get() as { n: number };
        if (n >= this.maxQueued) {
          throw new AppError(429, 'queue_full', 'Too many exports in progress; try again shortly', undefined, {
            'Retry-After': '10',
          });
        }
        const id = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO export_jobs (id, document_id, doc_rev, snapshot_json, snapshot_hash, page_size, status, created_at, renderer_version)
             VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
          )
          .run(id, documentId, snapshot.docRev, JSON.stringify(snapshot), hash, pageSize, nowIso(), RENDERER_VERSION);
        return this.get(id);
      })
      .immediate();
  }

  /** An in-flight job for this exact snapshot, or a finished one whose PDF is still on disk. */
  private reusable(hash: string): JobRow | undefined {
    const rows = this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM export_jobs WHERE snapshot_hash = ? AND status IN ('queued','running','succeeded')
         ORDER BY created_at DESC LIMIT 5`,
      )
      .all(hash) as JobRow[];
    return rows.find((r) => r.status !== 'succeeded' || (r.file_path !== null && fs.existsSync(r.file_path)));
  }

  private rowOf(id: string): JobRow {
    const row = this.db.prepare(`SELECT ${JOB_COLUMNS} FROM export_jobs WHERE id = ?`).get(id) as JobRow | undefined;
    if (!row) throw notFound('Export');
    return row;
  }

  get(id: string): ExportJobDto {
    return this.dto(this.rowOf(id));
  }

  filePath(id: string): { path: string; title: string } {
    const row = this.rowOf(id);
    if (row.status !== 'succeeded' || !row.file_path) throw conflict('Export is not ready');
    // Retention may have removed the file while the row is still around.
    if (!fs.existsSync(row.file_path)) throw new AppError(410, 'gone', 'This export has expired; export the document again');
    return { path: row.file_path, title: row.snap_title ?? '' };
  }

  list(documentId?: string, limit = 50): ExportJobDto[] {
    const rows = (
      documentId
        ? this.db
            .prepare(`SELECT ${JOB_COLUMNS} FROM export_jobs WHERE document_id = ? ORDER BY created_at DESC LIMIT ?`)
            .all(documentId, limit)
        : this.db.prepare(`SELECT ${JOB_COLUMNS} FROM export_jobs ORDER BY created_at DESC LIMIT ?`).all(limit)
    ) as JobRow[];
    return rows.map((r) => this.dto(r));
  }

  activeCount(): number {
    return (
      this.db.prepare("SELECT COUNT(*) AS n FROM export_jobs WHERE status IN ('queued','running')").get() as {
        n: number;
      }
    ).n;
  }

  /** Retry a failed export as a fresh job from the same frozen snapshot. */
  retry(id: string): ExportJobDto {
    return this.db
      .transaction(() => {
        const row = this.rowOf(id);
        if (row.status !== 'failed') throw conflict('Only failed exports can be retried');
        if (this.activeCount() >= this.maxQueued) {
          throw new AppError(429, 'queue_full', 'Too many exports in progress; try again shortly', undefined, {
            'Retry-After': '10',
          });
        }
        this.db
          .prepare(
            "UPDATE export_jobs SET status='queued', attempts=0, error=NULL, run_after=0, lease_until=NULL, worker_id=NULL, finished_at=NULL WHERE id = ?",
          )
          .run(id);
        return this.get(id);
      })
      .immediate();
  }

  private dto(r: JobRow): ExportJobDto {
    let queuePosition: number | null = null;
    if (r.status === 'queued') {
      queuePosition = (
        this.db
          // rowid breaks ties between jobs created in the same millisecond (bursts).
          .prepare(
            `SELECT COUNT(*) AS n FROM export_jobs WHERE status = 'queued'
             AND (created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM export_jobs WHERE id = ?)))`,
          )
          .get(r.created_at, r.created_at, r.id) as { n: number }
      ).n;
    }
    return {
      id: r.id,
      documentId: r.document_id,
      documentTitle: r.snap_title ?? '',
      docRev: r.doc_rev,
      pageSize: r.page_size,
      pages: r.snap_pages ?? null,
      status: r.status,
      queuePosition,
      attempts: r.attempts,
      error: r.error,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      downloadUrl: r.status === 'succeeded' ? `/api/exports/${r.id}/file` : null,
      bytes: r.bytes,
      pageCount: r.page_count,
      warnings: JSON.parse(r.warnings_json || '[]') as ExportWarning[],
    };
  }
}

/**
 * Durable leased queue on SQLite. A worker claims a job by writing a lease; it must heartbeat
 * while rendering. A crashed worker's lease expires and the job is reclaimed (up to MAX_ATTEMPTS).
 */
export class ExportQueue {
  constructor(private readonly db: DB) {}

  claim(workerId: string, now = Date.now()): ClaimedJob | null {
    return this.db
      .transaction(() => {
        // Jobs whose lease expired after their final attempt are failed, not retried forever.
        this.db
          .prepare(
            `UPDATE export_jobs SET status='failed', error=COALESCE(error,'Export worker stopped responding'), finished_at=?
             WHERE status='running' AND lease_until < ? AND attempts >= ?`,
          )
          .run(nowIso(), now, MAX_ATTEMPTS);
        const row = this.db
          .prepare(
            `SELECT id FROM export_jobs
             WHERE (status='queued' AND run_after <= ?) OR (status='running' AND lease_until < ?)
             ORDER BY created_at, rowid LIMIT 1`,
          )
          .get(now, now) as { id: string } | undefined;
        if (!row) return null;
        const job = this.db
          .prepare(
            `UPDATE export_jobs SET status='running', attempts=attempts+1, lease_until=?, worker_id=?,
             started_at=COALESCE(started_at, ?) WHERE id = ? RETURNING id, attempts, snapshot_json, snapshot_hash`,
          )
          .get(now + LEASE_MS, workerId, nowIso(), row.id) as {
          id: string;
          attempts: number;
          snapshot_json: string;
          snapshot_hash: string;
        };
        return {
          id: job.id,
          attempts: job.attempts,
          snapshot: JSON.parse(job.snapshot_json) as ExportSnapshot,
          hash: job.snapshot_hash,
        };
      })
      .immediate();
  }

  heartbeat(id: string, workerId: string, now = Date.now()): boolean {
    const res = this.db
      .prepare("UPDATE export_jobs SET lease_until = ? WHERE id = ? AND worker_id = ? AND status='running'")
      .run(now + LEASE_MS, id, workerId);
    return res.changes === 1;
  }

  /** Record the result. False when this worker no longer owns the job (its lease was lost). */
  succeed(id: string, workerId: string, result: { filePath: string; bytes: number; pageCount: number; warnings: ExportWarning[] }): boolean {
    return (
      this.db
        .prepare(
          `UPDATE export_jobs SET status='succeeded', file_path=?, bytes=?, page_count=?, warnings_json=?, error=NULL,
           finished_at=?, lease_until=NULL WHERE id = ? AND worker_id = ? AND status='running'`,
        )
        .run(result.filePath, result.bytes, result.pageCount, JSON.stringify(result.warnings), nowIso(), id, workerId)
        .changes === 1
    );
  }

  /** `permanent` skips the retries (the error cannot be fixed by running the job again). */
  fail(id: string, workerId: string, message: string, attempts: number, now = Date.now(), permanent = false): boolean {
    const safe = message.slice(0, 500);
    const res =
      permanent || attempts >= MAX_ATTEMPTS
        ? this.db
            .prepare(
              "UPDATE export_jobs SET status='failed', error=?, finished_at=?, lease_until=NULL WHERE id = ? AND worker_id = ? AND status='running'",
            )
            .run(safe, nowIso(), id, workerId)
        : this.db
            .prepare(
              "UPDATE export_jobs SET status='queued', error=?, run_after=?, lease_until=NULL, worker_id=NULL WHERE id = ? AND worker_id = ? AND status='running'",
            )
            .run(safe, now + 1000 * 2 ** (attempts - 1), id, workerId);
    return res.changes === 1;
  }

  /** Remove export artifacts for jobs older than the retention window. Returns file paths to delete. */
  expire(olderThanIso: string): string[] {
    const rows = this.db
      .prepare("SELECT id, file_path FROM export_jobs WHERE status IN ('succeeded','failed') AND created_at < ?")
      .all(olderThanIso) as { id: string; file_path: string | null }[];
    const del = this.db.prepare('DELETE FROM export_jobs WHERE id = ?');
    const stillUsed = this.db.prepare('SELECT 1 FROM export_jobs WHERE file_path = ? LIMIT 1');
    return this.db.transaction(() => {
      rows.forEach((r) => del.run(r.id));
      // exports/<hash>.pdf is shared by every job of the same snapshot: keep it while a newer one points at it.
      const paths = new Set(rows.map((r) => r.file_path).filter((p): p is string => !!p));
      return [...paths].filter((p) => !stillUsed.get(p));
    }).immediate();
  }
}
