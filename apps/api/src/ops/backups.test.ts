import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import { backupStatus, exportD1Backup, nextBackupAt, runScheduledBackups } from "./backups.ts";

/** D1 over in-memory SQLite, refusing to read its own tables as D1 does. */
function fakeD1(db: DatabaseSync, refuse = /FROM\s+"_cf_/iu): D1Database {
  type Statement = {
    run(): Promise<unknown>;
    all(): Promise<{ results: unknown[] }>;
    first(): Promise<unknown>;
  };
  return {
    prepare(sql: string) {
      let args: SQLInputValue[] = [];
      const statement = {
        bind(...values: SQLInputValue[]) {
          args = values;
          return statement;
        },
        async all() {
          if (refuse.test(sql)) {
            throw new Error("D1_ERROR: not authorized: SQLITE_AUTH");
          }
          return { results: db.prepare(sql).all(...args) };
        },
        async first() {
          if (refuse.test(sql)) {
            throw new Error("D1_ERROR: not authorized: SQLITE_AUTH");
          }
          return db.prepare(sql).get(...args) ?? null;
        },
        async run() {
          db.prepare(sql).run(...args);
          return { success: true };
        },
      };
      return statement;
    },
    async batch(statements: Statement[]) {
      const results = [];
      for (const statement of statements) {
        results.push(await statement.all());
      }
      return results;
    },
  } as unknown as D1Database;
}

/** The accounts database as the migrations leave it. */
function accounts() {
  const folder = new URL("../../migrations/", import.meta.url);
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(folder)
    .filter((n) => n.endsWith(".sql"))
    .toSorted()) {
    db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  return db;
}

/** An instance with two members; the library of `broken` cannot be read. */
function instance(db: DatabaseSync, refuse?: RegExp, broken = "b") {
  db.exec(`INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
    VALUES ('a','a','A','lib-a',1,1,1), ('b','b','B','lib-b',1,1,0)`);
  const written: string[] = [];
  const env = {
    STAGE: "production",
    ACCOUNTS: fakeD1(db, refuse),
    BACKUPS: {
      async put(key: string) {
        written.push(key);
      },
    },
    LIBRARIES: {
      getByName: (name: string) => ({
        async backup() {
          if (name === `lib-${broken}`) {
            throw new Error("Durable Object exceeded its CPU time limit and was reset.");
          }
          return new Response("{}");
        },
      }),
    },
  } as unknown as Env;
  return { env, written };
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

it("records a backup that missed a library, and tells the owner", async () => {
  const db = accounts();
  const { env, written } = instance(db);
  await expect(runScheduledBackups(env, Date.parse("2026-12-18T03:15:00Z"))).rejects.toThrow(
    "Library backups failed",
  );
  expect(written.filter((key) => key.includes("/library/"))).toHaveLength(1);
  const status = await backupStatus(env.ACCOUNTS, Date.now());
  expect(status).toMatchObject({
    latest: {
      outcome: "partial",
      libraries: 1,
      failures: ["@b: Durable Object exceeded its CPU time limit and was reset."],
      error: null,
    },
    lastSucceededAt: null,
  });
  expect(status.latest?.finishedAt).not.toBeNull();
});

it("records a backup that stopped, and keeps when the last one succeeded", async () => {
  const db = accounts();
  const { env } = instance(db, /FROM\s+"_cf_|FROM\s+"users"/iu, "none");
  const yesterday = Date.now() - 24 * 60 * 60 * 1000;
  db.prepare(
    "INSERT INTO backup_runs(generation, started_at, finished_at, libraries) VALUES ('old', ?, ?, 2)",
  ).run(yesterday, yesterday + 1000);
  await expect(runScheduledBackups(env, Date.now())).rejects.toThrow("SQLITE_AUTH");
  expect(await backupStatus(env.ACCOUNTS, Date.now())).toMatchObject({
    latest: { outcome: "failed", libraries: 0, error: "D1_ERROR: not authorized: SQLITE_AUTH" },
    lastSucceededAt: new Date(yesterday + 1000).toISOString(),
  });
});

it("tells a backup that is running from one that was stopped without a word", async () => {
  const db = accounts();
  const env = { ACCOUNTS: fakeD1(db) } as unknown as Env;
  const now = Date.now();
  db.prepare("INSERT INTO backup_runs(generation, started_at) VALUES ('a', ?)").run(now - 60_000);
  expect((await backupStatus(env.ACCOUNTS, now)).latest?.outcome).toBe("running");
  expect((await backupStatus(env.ACCOUNTS, now + 2 * 60 * 60 * 1000)).latest?.outcome).toBe(
    "interrupted",
  );
});

it("backs up every library and forgets runs older than the backups", async () => {
  const db = accounts();
  const { env, written } = instance(db, undefined, "none");
  db.exec(`INSERT INTO backup_runs(generation, started_at, finished_at) VALUES ('ancient', 1, 2)`);
  await runScheduledBackups(env, Date.now());
  expect(written.filter((key) => key.includes("/library/"))).toHaveLength(2);
  expect(
    db.prepare("SELECT generation FROM backup_runs WHERE generation = 'ancient'").all(),
  ).toEqual([]);
  expect(await backupStatus(env.ACCOUNTS, Date.now())).toMatchObject({
    latest: { outcome: "succeeded", libraries: 2, failures: [] },
  });
});

it("tells when the next daily backup is due, in UTC", () => {
  expect(new Date(nextBackupAt(Date.parse("2026-12-18T01:00:00Z"))).toISOString()).toBe(
    "2026-12-18T03:15:00.000Z",
  );
  expect(new Date(nextBackupAt(Date.parse("2026-12-18T03:15:00Z"))).toISOString()).toBe(
    "2026-12-19T03:15:00.000Z",
  );
  expect(new Date(nextBackupAt(Date.parse("2026-12-31T23:00:00Z"))).toISOString()).toBe(
    "2027-01-01T03:15:00.000Z",
  );
});
