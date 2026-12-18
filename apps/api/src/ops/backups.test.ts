import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { exportD1Backup } from "./backups.ts";

/** D1 over in-memory SQLite, refusing to read its own tables as D1 does. */
function fakeD1(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = {
        args: [] as SQLInputValue[],
        bind(...args: SQLInputValue[]) {
          statement.args = args;
          return statement;
        },
        async all() {
          if (/FROM\s+"_cf_/iu.test(sql)) {
            throw new Error("D1_ERROR: not authorized: SQLITE_AUTH");
          }
          return { results: db.prepare(sql).all(...statement.args) };
        },
      };
      return statement;
    },
  } as unknown as D1Database;
}

it("backs up the accounts database without D1's own tables, so that it restores", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB);
    CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE INDEX users_name ON users(name);
    CREATE TABLE sessions_x (id TEXT PRIMARY KEY);
    INSERT INTO _cf_KV VALUES ('k', X'00');
    INSERT INTO users VALUES ('u1', 'O''Neil'), ('u2', 'Ann');
  `);
  const backup = await exportD1Backup(fakeD1(db), "production", "2026-12-18T03:15:00.000Z");
  const sql = new TextDecoder().decode(backup.body);
  expect(sql).not.toContain("_cf_KV");

  const restored = new DatabaseSync(":memory:");
  restored.exec(sql);
  expect(restored.prepare("SELECT id, name FROM users ORDER BY id").all()).toEqual([
    { id: "u1", name: "O'Neil" },
    { id: "u2", name: "Ann" },
  ]);
  expect(
    restored.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name").all(),
  ).toEqual([
    { name: "sqlite_autoindex_sessions_x_1" },
    { name: "sqlite_autoindex_users_1" },
    { name: "users_name" },
  ]);
});
