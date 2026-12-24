import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { migrate as migrateLibrary } from "../src/library/migrate.ts";
import { PLAYBACK_SCHEMA } from "../src/playback/schema.ts";
import { SANDBOX_HISTORY_SCHEMA, SANDBOX_STATE_SCHEMA } from "../src/sandbox-db/schema.ts";

const API_DIR = resolve(import.meta.dirname, "..");
const DEV_DB_DIR = join(API_DIR, ".reylo-dev");

function resetDatabase(filename: string, apply: (db: DatabaseSync) => void): void {
  const path = join(DEV_DB_DIR, filename);
  for (const suffix of ["", "-shm", "-wal"]) {
    rmSync(`${path}${suffix}`, { force: true });
  }
  const db = new DatabaseSync(path);
  try {
    apply(db);
  } finally {
    db.close();
  }
}

mkdirSync(DEV_DB_DIR, { recursive: true });

const migrationsDir = join(API_DIR, "migrations");
const migrationFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .toSorted();

resetDatabase("accounts.sqlite", (db) => {
  for (const file of migrationFiles) {
    db.exec(readFileSync(join(migrationsDir, file), "utf8"));
  }
});

resetDatabase("playback.sqlite", (db) => {
  db.exec(PLAYBACK_SCHEMA);
});

resetDatabase("sandbox.sqlite", (db) => {
  for (const statement of [...SANDBOX_STATE_SCHEMA, ...SANDBOX_HISTORY_SCHEMA]) {
    db.exec(statement);
  }
});

resetDatabase("library.sqlite", (db) => {
  migrateLibrary({
    sql: {
      databaseSize: 0,
      exec(sql: string) {
        if (/^\s*(SELECT|WITH|PRAGMA)/iu.test(sql)) {
          const rows = db.prepare(sql).all();
          return Object.assign(rows, {
            toArray: () => rows,
          });
        }
        db.exec(sql);
        return Object.assign([], {
          toArray: () => [],
        });
      },
    } as unknown as SqlStorage,
  });
});
