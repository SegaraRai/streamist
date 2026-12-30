import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { stubFixedLengthStream } from "../../tests/fixed-length-stream.ts";
import type { Env } from "../env.ts";
import {
  backupStatus,
  exportD1Backup,
  nextBackupAt,
  runBackup,
  runScheduledBackups,
  startManualBackup,
} from "./backups.ts";

/** In-memory SQLite mock of D1 that blocks reads from internal `_cf_` tables like production D1. */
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

/** Creates an in-memory accounts database with all migrations applied. */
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

/**
 * Seeds an instance with two members where the library of `broken` throws on its first `failures`
 * backups.
 */
function instance(db: DatabaseSync, refuse?: RegExp, broken = "b", failures = Infinity) {
  db.exec(`INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
    VALUES ('a','a','A','lib-a',1,1,1), ('b','b','B','lib-b',1,1,0)`);
  const written: string[] = [];
  let failed = 0;
  const env = {
    STAGE: "production",
    ACCOUNTS: fakeD1(db, refuse),
    BACKUPS: {
      async put(key: string, value: unknown) {
        if (value instanceof ReadableStream) {
          await new Response(value).arrayBuffer();
        }
        written.push(key);
      },
    },
    LIBRARIES: {
      getByName: (name: string) => ({
        async backup() {
          if (name === `lib-${broken}` && failed < failures) {
            failed += 1;
            throw new Error("Durable Object exceeded its CPU time limit and was reset.");
          }
          return { body: new Response("{}").body, size: 2, sha256: "00" };
        },
      }),
    },
  } as unknown as Env;
  return { env, written };
}

const wait = vi.fn(async () => {});

beforeAll(() => {
  stubFixedLengthStream();
  vi.stubGlobal("scheduler", { wait });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => {
  wait.mockClear();
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

it("records a partial backup when one library fails and reports the failure to the owner", async () => {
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
  expect(wait).toHaveBeenCalledTimes(2);
});

it("backs up again only the library that failed, such as during a deployment", async () => {
  const { env, written } = instance(accounts(), undefined, "a", 1);
  await runScheduledBackups(env, Date.now());
  expect(wait).toHaveBeenCalledTimes(1);
  expect(
    written.filter((key) => key.includes("/library/")).map((key) => key.split("/").at(-3)),
  ).toEqual(["b", "a"]);
  expect(await backupStatus(env.ACCOUNTS, Date.now())).toMatchObject({
    latest: { outcome: "succeeded", libraries: 2, failures: [] },
  });
});

it("records a failed backup while preserving the previous lastSucceededAt timestamp", async () => {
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

it("distinguishes an in-progress backup from one interrupted without updating status", async () => {
  const db = accounts();
  const env = { ACCOUNTS: fakeD1(db) } as unknown as Env;
  const now = Date.now();
  db.prepare("INSERT INTO backup_runs(generation, started_at) VALUES ('a', ?)").run(now - 60_000);
  expect((await backupStatus(env.ACCOUNTS, now)).latest?.outcome).toBe("running");
  expect((await backupStatus(env.ACCOUNTS, now + 2 * 60 * 60 * 1000)).latest?.outcome).toBe(
    "interrupted",
  );
});

it("backs up all libraries and prunes run records older than the backup retention window", async () => {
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

/** An instance whose Workflows run when `finish` is called. */
function manual(db: DatabaseSync, broken = "none") {
  const { env, written } = instance(db, undefined, broken);
  const created: { generation: string; startedAt: number }[] = [];
  Object.assign(env, {
    BACKUP_WORKFLOW: {
      create: async ({ params }: { params: (typeof created)[number] }) => {
        created.push(params);
        return { id: "workflow" };
      },
    },
  });
  const finish = async () => {
    const { generation, startedAt } = created.at(-1)!;
    await runBackup(env, generation, startedAt);
  };
  return { env, written, created, finish };
}

const NOON = Date.parse("2026-12-18T12:00:00Z");

it("runs a backup that the owner starts, one at a time", async () => {
  const { env, written, created, finish } = manual(accounts());
  // Both pass the check of the time, and only one records its start.
  const started = await Promise.all([startManualBackup(env, NOON), startManualBackup(env, NOON)]);
  expect(started).toEqual([{ started: true }, { started: false, blockedBy: "running" }]);
  expect(created).toHaveLength(1);
  expect(await backupStatus(env.ACCOUNTS, NOON)).toMatchObject({
    latest: { outcome: "running" },
    blockedBy: "running",
  });
  await finish();
  expect(written.filter((key) => key.includes("/library/"))).toHaveLength(2);
  expect(await backupStatus(env.ACCOUNTS, NOON)).toMatchObject({
    latest: { outcome: "succeeded", libraries: 2 },
    blockedBy: null,
  });
  expect(await startManualBackup(env, NOON + 1)).toEqual({ started: true });
});

it("lets the owner start a backup again after one was interrupted", async () => {
  const { env } = manual(accounts());
  await startManualBackup(env, NOON);
  const minutes = (count: number) => NOON + count * 60_000;
  expect(await startManualBackup(env, minutes(19))).toMatchObject({ blockedBy: "running" });
  expect((await backupStatus(env.ACCOUNTS, minutes(20))).latest?.outcome).toBe("interrupted");
  expect(await startManualBackup(env, minutes(20))).toEqual({ started: true });
});

it.each([
  ["02:59:59", null],
  ["03:00:00", "scheduled"],
  ["03:15:00", "scheduled"],
  ["03:19:59", "scheduled"],
  ["03:20:00", null],
])("keeps manual backups away from the daily one: at %s, %s", async (time, blockedBy) => {
  const { env, created } = manual(accounts());
  const now = Date.parse(`2026-12-18T${time}Z`);
  expect((await backupStatus(env.ACCOUNTS, now)).blockedBy).toBe(blockedBy);
  expect(await startManualBackup(env, now)).toEqual(
    blockedBy ? { started: false, blockedBy } : { started: true },
  );
  expect(created).toHaveLength(blockedBy ? 0 : 1);
});

it("records a manual backup whose Workflow cannot start as failed", async () => {
  const { env } = manual(accounts());
  Object.assign(env, {
    BACKUP_WORKFLOW: {
      create: async () => {
        throw new Error("Workflows are unavailable");
      },
    },
  });
  await expect(startManualBackup(env, NOON)).rejects.toThrow("Workflows are unavailable");
  expect(await backupStatus(env.ACCOUNTS, NOON)).toMatchObject({
    latest: { outcome: "failed", error: "Workflows are unavailable" },
    blockedBy: null,
  });
});

it("computes the next scheduled daily backup time in UTC", () => {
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
