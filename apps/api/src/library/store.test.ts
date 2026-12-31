import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "./durable-object.ts";
import { LATEST_VERSION, migrate } from "./migrate.ts";
import { LIBRARY_SCHEMA } from "./schema.ts";

function library() {
  const db = new DatabaseSync(":memory:");
  const exec = (query: string) => {
    if (query.trimStart().startsWith("SELECT")) {
      return db.prepare(query).all();
    }
    db.exec(query);
    return [];
  };
  const lib = {
    sql: {
      exec,
    },
  } as unknown as LibraryDurableObject;
  return {
    db,
    lib,
  };
}

it("initializes a library idempotently", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("UPDATE library_state SET revision = 7");
    migrate(lib);
    const versions = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
    expect(versions.at(-1)).toEqual({ version: LATEST_VERSION });
    expect(new Set(versions.map(({ version }) => version)).size).toBe(versions.length);
    expect(db.prepare("SELECT revision FROM library_state").get()).toEqual({ revision: 7 });
  } finally {
    db.close();
  }
});

it("keeps the languages of names and titles, also in the trash", () => {
  const { db, lib } = library();
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (34, 1);
      ${LIBRARY_SCHEMA}
      INSERT INTO records(id, type, revision, updated_at) VALUES ('artist', 'artist', 1, 1);
      INSERT INTO artists(id, name, language, description, created_at)
      VALUES ('artist', '初音', 'ja', '', '');
    `);
    const entities = [
      { entityType: "source", id: "source" },
      { entityType: "track", id: "track", language: null, credits: [{ role: "primary" }] },
      { entityType: "album", id: "album", language: "zh-Hant", tagIds: [] },
      { entityType: "artist", id: "other", language: "ja" },
    ];
    db.prepare(
      `INSERT INTO trash(trash_id, kind, subject_id, name, track_count, image_count, byte_size,
        deleted_at, purge_at, snapshot) VALUES ('trash', 'album', 'album', '', 1, 0, 0, 1, 2, ?)`,
    ).run(JSON.stringify({ entities, rules: [] }));
    migrate(lib);
    expect(db.prepare("SELECT name_language FROM artists").get()).toEqual({ name_language: "ja" });
    const { snapshot } = db.prepare("SELECT snapshot FROM trash").get() as { snapshot: string };
    expect(JSON.parse(snapshot)).toEqual({
      entities: [
        { entityType: "source", id: "source" },
        { entityType: "track", id: "track", titleLanguage: null, credits: [{ role: "primary" }] },
        { entityType: "album", id: "album", titleLanguage: "zh-Hant", tagIds: [] },
        { entityType: "artist", id: "other", nameLanguage: "ja" },
      ],
      rules: [],
    });
  } finally {
    db.close();
  }
});

it("keeps earlier merges without disc number changes", () => {
  const { db, lib } = library();
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (34, 1);
      ${LIBRARY_SCHEMA}
      INSERT INTO entity_redirects(entity_type, source_id, target_id, created_at)
      VALUES ('album', 'old', 'new', 1);
    `);
    migrate(lib);
    expect(
      db.prepare("SELECT source_id, target_id, disc_numbers FROM entity_redirects").all(),
    ).toEqual([
      {
        source_id: "old",
        target_id: "new",
        disc_numbers: "[]",
      },
    ]);
  } finally {
    db.close();
  }
});

it("preserves a library that already ran all earlier migrations", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("INSERT INTO schema_migrations(version, applied_at) VALUES (16, 1), (33, 1)");
    expect(() => migrate(lib)).not.toThrow();
  } finally {
    db.close();
  }
});

it("rejects a library from before v0.11.0 without changing it", () => {
  const { db, lib } = library();
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations(version, applied_at) VALUES (16, 1), (33, 1);
    `);
    expect(() => migrate(lib)).toThrow("update to v0.11.0 first");
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([
      {
        name: "schema_migrations",
      },
    ]);
  } finally {
    db.close();
  }
});
