import type { LibraryDurableObject } from "./durable-object.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";

/** The schema version `LIBRARY_SCHEMA` creates. */
const BASE_VERSION = 16;

/** Changes to the library database after the first release, applied in order. */
const MIGRATIONS: readonly { version: number; sql: string }[] = [
  {
    // A job removed from the import history keeps its row: a later commit of the same source
    // must still find it, or the source would be imported again or its files discarded.
    version: 17,
    sql: "ALTER TABLE jobs ADD COLUMN hidden_at INTEGER",
  },
  {
    // What a delete command removed stays restorable until `purge_at`, and its objects stay in
    // the bucket until then.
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
    // What each finished file should have made, as [entityType, entityId] pairs, so that a check
    // finds what is missing by looking it up instead of reading every file's command again.
    version: 20,
    sql: `
      CREATE TABLE ingest_expectations (
        item_id TEXT PRIMARY KEY REFERENCES job_items(item_id) ON DELETE CASCADE,
        entities TEXT NOT NULL CHECK (json_valid(entities))
      )`,
  },
];

export function migrate(lib: Pick<LibraryDurableObject, "sql">): void {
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
    if (migration.version > (version ?? BASE_VERSION)) {
      lib.sql.exec(`
        ${migration.sql};
        INSERT INTO schema_migrations(version, applied_at)
        VALUES (${String(migration.version)}, unixepoch('subsec') * 1000);
      `);
    }
  }
}

export function currentRevision(lib: LibraryDurableObject): number {
  return (
    [
      ...lib.sql.exec<{ revision: number }>(
        "SELECT revision FROM library_state WHERE singleton = 1",
      ),
    ][0]?.revision ?? 0
  );
}

/** Records the library's new revision; the account's open pages hear of it. */
export function setLibraryRevision(lib: LibraryDurableObject, revision: number, now = Date.now()) {
  lib.sql.exec(
    "UPDATE library_state SET revision = ?, updated_at = ? WHERE singleton = 1",
    revision,
    now,
  );
  lib.announceChange();
}

export function bumpLibraryRevision(lib: LibraryDurableObject, now = Date.now()): void {
  lib.sql.exec(
    "UPDATE library_state SET revision = revision + 1, updated_at = ? WHERE singleton = 1",
    now,
  );
  lib.publicSnapshotCache = null;
  lib.deliveredSnapshotCache = null;
  lib.announceChange();
}
