import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "./durable-object.ts";
import { LATEST_VERSION, migrate } from "./migrate.ts";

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
    expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual([
      {
        version: LATEST_VERSION,
      },
    ]);
    expect(db.prepare("SELECT revision FROM library_state").get()).toEqual({ revision: 7 });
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
