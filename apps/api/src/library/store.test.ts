import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "./durable-object.ts";
import { migrate } from "./store.ts";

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

it("creates a library once, at the version of the first release", () => {
  const { db, lib } = library();
  try {
    migrate(lib);
    db.exec("UPDATE library_state SET revision = 7");
    migrate(lib);
    expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual([
      { version: 16 },
      { version: 17 },
    ]);
    expect(db.prepare("SELECT revision FROM library_state").get()).toEqual({ revision: 7 });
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
