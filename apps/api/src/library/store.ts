import type { LibraryDurableObject } from "./durable-object.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";

/** The schema version `LIBRARY_SCHEMA` creates. */
const BASE_VERSION = 16;

/** Changes since the first release, in order; a library runs those it has not. */
const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 17,
    // The digest of the file or embedded picture an image was rendered from, which tells the same
    // picture apart from a different one when an import carries it more than once.
    sql: `
      CREATE TABLE image_sources (
        image_id TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64)
      );
      CREATE INDEX image_sources_sha256 ON image_sources(sha256);
    `,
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
  for (const migration of MIGRATIONS.filter((entry) => entry.version > (version ?? BASE_VERSION))) {
    lib.sql.exec(`
      ${migration.sql}
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (${String(migration.version)}, unixepoch('subsec') * 1000);
    `);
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

export function bumpLibraryRevision(lib: LibraryDurableObject, now = Date.now()): void {
  lib.sql.exec(
    "UPDATE library_state SET revision = revision + 1, updated_at = ? WHERE singleton = 1",
    now,
  );
  lib.publicSnapshotCache = null;
  lib.deliveredSnapshotCache = null;
}
