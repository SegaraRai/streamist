import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "./durable-object.ts";
import { migrate } from "./migrate.ts";

function library() {
  const db = new DatabaseSync(":memory:");
  const exec = (query: string) => {
    if (query.trimStart().startsWith("SELECT")) {
      return db.prepare(query).all();
    }
    db.exec(query);
    return [];
  };
  const lib = { sql: { exec } } as unknown as LibraryDurableObject;
  return { db, lib };
}

it("creates a library once, at the first release and with every later migration", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("UPDATE library_state SET revision = 7");
    migrate(lib);
    expect(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all()).toEqual([
      { version: 16 },
      { version: 17 },
      { version: 18 },
      { version: 19 },
      { version: 20 },
      { version: 21 },
      { version: 22 },
      { version: 23 },
      { version: 24 },
      { version: 25 },
      { version: 26 },
    ]);
    expect(db.prepare("SELECT revision FROM library_state").get()).toEqual({ revision: 7 });
  } finally {
    db.close();
  }
});

it("lets a library of the first release hide jobs from the import history", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec(`
      DROP INDEX entities_attachment_album;
      DROP INDEX entities_attachment_file;
      DROP TABLE plays;
      DROP TABLE play_purges;
      DROP TABLE entity_redirects;
      DROP INDEX cloud_ready;
      ALTER TABLE job_items DROP COLUMN cloud_priority;
      DROP INDEX job_items_progress;
      DROP TABLE cloud_dispatch;
      ALTER TABLE job_items DROP COLUMN cloud_retries;
      ALTER TABLE jobs DROP COLUMN hidden_at;
      DROP TABLE trash;
      DROP TABLE trash_objects;
      DROP INDEX artifacts_item;
      DROP TABLE ingest_expectations;
      ALTER TABLE images DROP COLUMN placeholder;
      ALTER TABLE source_files DROP COLUMN media_info_json;
      ALTER TABLE library_state DROP COLUMN last_repair_json;
      DELETE FROM schema_migrations WHERE version > 16;
    `);
    migrate(lib);
    expect(
      db.prepare("SELECT name FROM pragma_table_info('jobs') WHERE name = 'hidden_at'").all(),
    ).toEqual([{ name: "hidden_at" }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'trash'").all()).toEqual([
      { name: "trash" },
    ]);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'artifacts_item'").all(),
    ).toEqual([{ name: "artifacts_item" }]);
    expect(
      db.prepare("SELECT name FROM pragma_table_info('images') WHERE name = 'placeholder'").all(),
    ).toEqual([{ name: "placeholder" }]);
    expect(
      db
        .prepare(
          "SELECT name FROM pragma_table_info('source_files') WHERE name = 'media_info_json'",
        )
        .all(),
    ).toEqual([{ name: "media_info_json" }]);
    expect(
      db
        .prepare(
          "SELECT name FROM pragma_table_info('library_state') WHERE name = 'last_repair_json'",
        )
        .all(),
    ).toEqual([{ name: "last_repair_json" }]);
  } finally {
    db.close();
  }
});

it("leaves a library that ran every earlier migration as it is", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("INSERT INTO schema_migrations(version, applied_at) VALUES (1, 1), (15, 1)");
    expect(() => migrate(lib)).not.toThrow();
  } finally {
    db.close();
  }
});

it("refuses a library from before the first release instead of using it half-migrated", () => {
  const { db, lib } = library();
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations(version, applied_at) VALUES (1, 1), (15, 1);
    `);
    expect(() => migrate(lib)).toThrow("schema version 15");
  } finally {
    db.close();
  }
});
