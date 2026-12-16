import type { LibraryDurableObject } from "./durable-object.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";

/** The schema version `LIBRARY_SCHEMA` creates. The next migration is 17. */
const BASE_VERSION = 16;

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
