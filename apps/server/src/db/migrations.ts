/** Forward-only, append-only migrations. Never edit an applied migration — add a new one. */
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE documents (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        markdown    TEXT NOT NULL,
        rev         INTEGER NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        deleted_at  TEXT
      );
      CREATE INDEX documents_updated ON documents(updated_at DESC) WHERE deleted_at IS NULL;

      CREATE TABLE blobs (
        sha256  TEXT PRIMARY KEY,
        mime    TEXT NOT NULL,
        bytes   INTEGER NOT NULL,
        width   INTEGER NOT NULL,
        height  INTEGER NOT NULL
      );

      CREATE TABLE images (
        id           TEXT PRIMARY KEY,
        document_id  TEXT NOT NULL REFERENCES documents(id),
        blob_sha     TEXT NOT NULL REFERENCES blobs(sha256),
        current_rev  INTEGER NOT NULL,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX images_document ON images(document_id);

      -- Immutable: every save of an image's edits is a new row. Versions point at (image, rev).
      CREATE TABLE image_revisions (
        image_id    TEXT NOT NULL REFERENCES images(id),
        rev         INTEGER NOT NULL,
        edits_json  TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        PRIMARY KEY (image_id, rev)
      );

      CREATE TABLE document_versions (
        id               TEXT PRIMARY KEY,
        document_id      TEXT NOT NULL REFERENCES documents(id),
        doc_rev          INTEGER NOT NULL,
        title            TEXT NOT NULL,
        markdown         TEXT NOT NULL,
        image_revs_json  TEXT NOT NULL,
        content_hash     TEXT NOT NULL,
        reason           TEXT NOT NULL,
        label            TEXT,
        created_at       TEXT NOT NULL
      );
      CREATE INDEX versions_document ON document_versions(document_id, created_at DESC);

      CREATE TABLE export_jobs (
        id             TEXT PRIMARY KEY,
        document_id    TEXT NOT NULL REFERENCES documents(id),
        doc_rev        INTEGER NOT NULL,
        snapshot_json  TEXT NOT NULL,
        snapshot_hash  TEXT NOT NULL,
        page_size      TEXT NOT NULL,
        status         TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed')),
        attempts       INTEGER NOT NULL DEFAULT 0,
        error          TEXT,
        file_path      TEXT,
        bytes          INTEGER,
        page_count     INTEGER,
        lease_until    INTEGER,
        worker_id      TEXT,
        created_at     TEXT NOT NULL,
        started_at     TEXT,
        finished_at    TEXT,
        run_after      INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX export_jobs_status ON export_jobs(status, created_at);
      CREATE INDEX export_jobs_hash ON export_jobs(snapshot_hash, status);
      CREATE INDEX export_jobs_document ON export_jobs(document_id, created_at DESC);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE documents ADD COLUMN last_edit_at TEXT;
      ALTER TABLE blobs ADD COLUMN has_alpha INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE images ADD COLUMN deleted_at TEXT;
      ALTER TABLE image_revisions ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE document_versions ADD COLUMN description TEXT;
      CREATE INDEX versions_reason ON document_versions(document_id, reason);
      ALTER TABLE export_jobs ADD COLUMN warnings_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE export_jobs ADD COLUMN renderer_version TEXT;
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE documents ADD COLUMN custom_title TEXT;
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE bookmark_groups (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        position    INTEGER NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE TABLE bookmarks (
        document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        group_id    TEXT REFERENCES bookmark_groups(id) ON DELETE SET NULL,
        position    INTEGER NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX bookmarks_group ON bookmarks(group_id, position);
    `,
  },
];
