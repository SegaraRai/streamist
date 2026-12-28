import { ENTITY_CHANGES_MIGRATION } from "./changes-schema.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { JOBS_SCHEMA_MIGRATION } from "./jobs-schema.ts";
import { RELATIONAL_SCHEMA_MIGRATION } from "./relational-schema.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";
import { SEEN_VIEWS_MIGRATION } from "./seen-schema.ts";

/** The schema version `LIBRARY_SCHEMA` creates. */
const BASE_VERSION = 16;

/** Changes to the library database after the first release, applied in order. */
export const MIGRATIONS: readonly { version: number; sql: string }[] = [
  {
    // Retain hidden job rows so a later commit of the same source still finds the job instead of
    // re-importing or discarding its files.
    version: 17,
    sql: "ALTER TABLE jobs ADD COLUMN hidden_at INTEGER",
  },
  {
    // Soft-deleted entities remain restorable until `purge_at`, retaining their R2 objects until purged.
    version: 18,
    sql: `
      CREATE TABLE trash (
        trash_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        name TEXT NOT NULL,
        track_count INTEGER NOT NULL,
        image_count INTEGER NOT NULL,
        byte_size INTEGER NOT NULL,
        deleted_at INTEGER NOT NULL,
        purge_at INTEGER NOT NULL,
        snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
      );
      CREATE INDEX trash_purge ON trash(purge_at);
      CREATE TABLE trash_objects (
        trash_id TEXT NOT NULL,
        object_key TEXT NOT NULL,
        PRIMARY KEY(trash_id, object_key)
      );
      CREATE INDEX trash_objects_key ON trash_objects(object_key)`,
  },
  {
    // Checks and job lists look up an item's artifacts; without this each lookup read them all.
    version: 19,
    sql: "CREATE INDEX artifacts_item ON artifacts(item_id)",
  },
  {
    // Stores expected `[entityType, entityId]` pairs per completed item so integrity checks avoid
    // re-parsing every item's transform command.
    version: 20,
    sql: `
      CREATE TABLE ingest_expectations (
        item_id TEXT PRIMARY KEY REFERENCES job_items(item_id) ON DELETE CASCADE,
        entities TEXT NOT NULL CHECK (json_valid(entities))
      )`,
  },
  {
    // Compact spatial placeholder (`v1:<54-char base64url>` Oklab DCT hash) and source technical info.
    version: 21,
    sql: `
      ALTER TABLE images ADD COLUMN placeholder TEXT;
      ALTER TABLE source_files ADD COLUMN media_info_json TEXT
        CHECK (media_info_json IS NULL OR json_valid(media_info_json))`,
  },
  {
    version: 22,
    sql: `ALTER TABLE library_state ADD COLUMN last_repair_json TEXT
      CHECK (last_repair_json IS NULL OR json_valid(last_repair_json))`,
  },
  {
    version: 23,
    sql: `
      ALTER TABLE job_items ADD COLUMN cloud_retries INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE job_items ADD COLUMN cloud_priority INTEGER;
      UPDATE job_items SET cloud_priority=(
        SELECT json_extract(j.payload,'$.kind')='repair'
        FROM jobs j JOIN job_commands c ON c.job_id=j.job_id
        WHERE c.item_id=job_items.item_id AND COALESCE(json_extract(c.command,'$.executor'),'cloud')='cloud'
      );
      CREATE INDEX cloud_ready ON job_items(cloud_priority,item_id) WHERE status='pending' AND cloud_priority IS NOT NULL;
      CREATE INDEX job_items_progress ON job_items(job_id,status);
      CREATE TABLE cloud_dispatch (
        item_id TEXT PRIMARY KEY REFERENCES job_items(item_id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        slot INTEGER UNIQUE,
        waiting_since INTEGER,
        checked_at INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO cloud_dispatch(item_id, token, expires_at)
        SELECT item_id, lease_owner, COALESCE(lease_expires_at, 0) FROM job_items
        WHERE status = 'running' AND lease_owner LIKE 'workflow:%'`,
  },
  {
    // Merged albums and artists keep a pointer to their target so old links redirect.
    version: 24,
    sql: `
      CREATE TABLE entity_redirects (
        entity_type TEXT NOT NULL CHECK (entity_type IN ('album', 'artist')),
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(entity_type, source_id)
      );
      CREATE INDEX entity_redirects_target ON entity_redirects(entity_type, target_id);
      CREATE INDEX entity_redirects_created ON entity_redirects(created_at)`,
  },
  {
    // Per-profile play history. Records outlive deleted tracks (no foreign key; stores title/artist
    // snapshots). `seq` orders arrival for incremental sandbox sync (offline plays arrive late with
    // older timestamps). `play_purges` records erased windows so delayed device uploads do not
    // resurrect purged history.
    version: 25,
    sql: `
      CREATE TABLE plays (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        play_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        track_id TEXT NOT NULL,
        album_id TEXT,
        track_title TEXT NOT NULL,
        artist_name TEXT NOT NULL,
        album_title TEXT,
        started_at INTEGER NOT NULL,
        utc_offset_minutes INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        listened_ms INTEGER NOT NULL CHECK (listened_ms >= 0),
        end_position_ms INTEGER NOT NULL CHECK (end_position_ms >= 0),
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        start_reason TEXT NOT NULL,
        end_reason TEXT NOT NULL,
        user_queued INTEGER NOT NULL CHECK (user_queued IN (0, 1)),
        shuffled INTEGER NOT NULL CHECK (shuffled IN (0, 1)),
        context_kind TEXT,
        context_id TEXT,
        device_id TEXT NOT NULL,
        device_kind TEXT NOT NULL
      );
      CREATE INDEX plays_by_time ON plays(profile_id, started_at);
      CREATE INDEX plays_by_play ON plays(profile_id, play_id);
      CREATE TABLE play_purges (
        purge_id INTEGER PRIMARY KEY,
        profile_id TEXT NOT NULL,
        started_from INTEGER NOT NULL,
        started_until INTEGER NOT NULL,
        purged_at INTEGER NOT NULL
      );
      CREATE INDEX play_purges_by_profile ON play_purges(profile_id)`,
  },
  {
    // Index attachments by album and source file; drop redundant indexes already covered by
    // `job_items_progress` and the `ordered_relations` UNIQUE constraint.
    version: 26,
    sql: `
      CREATE INDEX entities_attachment_album ON entities(json_extract(payload, '$.albumId'))
        WHERE entity_type = 'attachment' AND deleted = 0;
      CREATE UNIQUE INDEX entities_attachment_file
        ON entities(json_extract(payload, '$.sourceFileId'))
        WHERE entity_type = 'attachment' AND deleted = 0;
      DROP INDEX IF EXISTS job_items_job;
      DROP INDEX IF EXISTS ordered_relations_order`,
  },
  {
    version: 27,
    sql: RELATIONAL_SCHEMA_MIGRATION,
  },
  {
    version: 28,
    sql: JOBS_SCHEMA_MIGRATION,
  },
  {
    // How the owner wants the library organized, in one row; none until they first save it.
    version: 29,
    sql: `
      CREATE TABLE library_policy (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        text TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  },
  {
    // The integrity check compares artifacts with the bucket's listing, a range of keys at a time.
    version: 30,
    sql: "CREATE INDEX artifacts_object ON artifacts(object_key)",
  },
  {
    version: 31,
    sql: ENTITY_CHANGES_MIGRATION,
  },
  {
    // Derived from the other tables by `texts.ts`, which fills it when it is first read.
    // The new indexes list albums and tracks in the order that pages show them.
    version: 32,
    sql: `
      CREATE TABLE library_texts (
        id TEXT PRIMARY KEY NOT NULL,
        type TEXT NOT NULL,
        sort_key TEXT,
        folded TEXT NOT NULL,
        letters TEXT NOT NULL,
        readable INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX library_texts_sorted ON library_texts(type, sort_key, id)
        WHERE sort_key IS NOT NULL;
      CREATE TABLE library_texts_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        version INTEGER NOT NULL,
        cursor INTEGER NOT NULL
      );
      DROP INDEX tracks_album;
      CREATE INDEX tracks_listed ON tracks(album_id, disc_number, track_number, id);
      CREATE INDEX albums_listed ON albums(created_at, id)`,
  },
  {
    // Copies follow `entity_changes` instead.
    version: 33,
    sql: `
      DROP TABLE sync_events;
      DROP TABLE analysis_changes`,
  },
  {
    // What each profile sees, for the queries that read the library.
    version: 34,
    sql: SEEN_VIEWS_MIGRATION,
  },
];

/** The schema version of this release. */
export const LATEST_VERSION = MIGRATIONS.at(-1)?.version ?? BASE_VERSION;

export function migrate(
  lib: Pick<LibraryDurableObject, "sql"> & Partial<Pick<LibraryDurableObject, "ctx">>,
  /** An earlier version to stop at, for tests of what comes after it. */
  target = LATEST_VERSION,
): void {
  // Run all pending migrations atomically so a failed migration leaves the previous schema intact.
  if (lib.ctx) {
    lib.ctx.storage.transactionSync(() => {
      applyMigrations(lib, target);
    });
  } else {
    applyMigrations(lib, target);
  }
}

function applyMigrations(lib: Pick<LibraryDurableObject, "sql">, target: number): void {
  lib.sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);
  const version =
    [
      ...lib.sql.exec<{ version: number | null }>(
        "SELECT MAX(version) AS version FROM schema_migrations",
      ),
    ][0]?.version ?? null;
  if (version === null) {
    lib.sql.exec(`
      ${LIBRARY_SCHEMA}
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (${String(BASE_VERSION)}, unixepoch('subsec') * 1000);
    `);
  } else if (version < BASE_VERSION) {
    throw new Error(
      `This library has schema version ${String(version)}, which predates the first release of Streamist`,
    );
  }
  for (const migration of MIGRATIONS) {
    if (migration.version > (version ?? BASE_VERSION) && migration.version <= target) {
      lib.sql.exec(`
        ${migration.sql};
        INSERT INTO schema_migrations(version, applied_at)
        VALUES (${String(migration.version)}, unixepoch('subsec') * 1000);
      `);
    }
  }
}
