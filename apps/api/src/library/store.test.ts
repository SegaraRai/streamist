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

it("initializes a library idempotently from base schema through all migrations", () => {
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
      { version: 27 },
      { version: 28 },
      { version: 29 },
      { version: 30 },
      { version: 31 },
      { version: 32 },
      { version: 33 },
      { version: 34 },
    ]);
    expect(db.prepare("SELECT revision FROM library_state").get()).toEqual({ revision: 7 });
  } finally {
    db.close();
  }
});

it("migrates a base-schema library through all subsequent schema additions", () => {
  const { db, lib } = library();
  try {
    migrate(lib, 16);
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

it("preserves a library that already ran all earlier migrations", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("INSERT INTO schema_migrations(version, applied_at) VALUES (1, 1), (15, 1)");
    expect(() => migrate(lib)).not.toThrow();
  } finally {
    db.close();
  }
});

it("rejects pre-release schema versions instead of partially migrating them", () => {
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
