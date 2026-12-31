import type { LibraryDurableObject } from "./durable-object.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";

/** The schema version `LIBRARY_SCHEMA` creates. */
const BASE_VERSION = 34;

/** Renames `language` of the entities in the trash, to restore them with it. */
const RENAME_TRASHED_LANGUAGES = `
  UPDATE trash SET snapshot = json_set(snapshot, '$.entities', json((
    SELECT json_group_array(json(entity)) FROM (
      SELECT CASE
        WHEN value ->> '$.entityType' = 'artist' THEN json_remove(
          json_set(value, '$.nameLanguage', value ->> '$.language'), '$.language')
        WHEN value ->> '$.entityType' IN ('album', 'track') THEN json_remove(
          json_set(value, '$.titleLanguage', value ->> '$.language'), '$.language')
        ELSE value
      END AS entity
      FROM json_each(trash.snapshot, '$.entities') ORDER BY key
    )
  )))`;

/** Changes to the library database after v0.11.0, applied in order. */
const MIGRATIONS: readonly {
  version: number;
  sql: string;
}[] = [
  {
    version: 35,
    sql: `
      ALTER TABLE artists RENAME COLUMN language TO name_language;
      ALTER TABLE albums RENAME COLUMN language TO title_language;
      ALTER TABLE tracks RENAME COLUMN language TO title_language;
      ${RENAME_TRASHED_LANGUAGES}`,
  },
  {
    version: 36,
    // The disc numbers chosen in an album merge, as a JSON array of `{ from, to }`.
    sql: "ALTER TABLE entity_redirects ADD COLUMN disc_numbers TEXT NOT NULL DEFAULT '[]'",
  },
];

/** The schema version of this release. */
export const LATEST_VERSION = MIGRATIONS.at(-1)?.version ?? BASE_VERSION;

export function migrate(
  lib: Pick<LibraryDurableObject, "sql"> & Partial<Pick<LibraryDurableObject, "ctx">>,
): void {
  // Run all pending migrations atomically so a failed migration leaves the previous schema intact.
  if (lib.ctx) {
    lib.ctx.storage.transactionSync(() => {
      applyMigrations(lib);
    });
  } else {
    applyMigrations(lib);
  }
}

function applyMigrations(lib: Pick<LibraryDurableObject, "sql">): void {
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
      `This library has schema version ${String(version)}, from before Streamist v0.11.0: update to v0.11.0 first`,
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
