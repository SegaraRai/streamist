import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { runScheduledMaintenance } from "../src/ops/scheduled.ts";
import { SCHEDULES } from "../src/ops/schedules.config.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";
import { stubFixedLengthStream } from "./fixed-length-stream.ts";

beforeEach(() => {
  stubFixedLengthStream();
  vi.spyOn(console, "error").mockReturnValue();
  vi.spyOn(console, "warn").mockReturnValue();
  vi.spyOn(console, "info").mockReturnValue();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Two accounts that each left an upload uncommitted; the library of the first is broken. */
function instance() {
  const db = openAccountsDb();
  db.exec(`
    INSERT INTO users(id, username, display_name, durable_object_name, created_at, updated_at)
      VALUES ('a', 'alice', 'Alice', 'a', 1, 1), ('b', 'bob', 'Bob', 'b', 1, 1);
    INSERT INTO upload_sources(user_id, id) VALUES ('a', 'sa'), ('b', 'sb');
    INSERT INTO uploads(source_file_id, user_id, source_id, object_key, filename, kind, media_type,
        byte_size, created_at, last_activity_at, completed_at)
      VALUES ('fa', 'a', 'sa', 'ka', 'a.flac', 'audio', 'audio/flac', 1, 1, 1, 1),
             ('fb', 'b', 'sb', 'kb', 'b.flac', 'audio', 'audio/flac', 1, 1, 1, 2);
  `);
  const env = {
    STAGE: "production",
    ACCOUNTS: fakeD1(db),
    BACKUPS: {
      put: async (_key: string, value: unknown) => {
        if (value instanceof ReadableStream) {
          await new Response(value).arrayBuffer();
        }
      },
    },
    LIBRARIES: {
      getByName: (name: string) => ({
        discardUncommittedSource: async () => {
          if (name === "a") {
            throw new Error("Durable Object was reset");
          }
          return {
            committed: false,
            discarded: 1,
          };
        },
        backup: async () => ({ body: new Response("{}").body, size: 2, sha256: "00" }),
      }),
    },
  } as unknown as Env;
  const run = (ran = env) =>
    runScheduledMaintenance(
      {
        cron: SCHEDULES.backup,
        scheduledTime: Date.now(),
      },
      ran,
    );
  const backups = () => db.prepare("SELECT libraries, error FROM backup_runs").all();
  return {
    db,
    env,
    run,
    backups,
  };
}

it("continues scheduled maintenance when one library fails to discard uncommitted uploads", async () => {
  const { db, run, backups } = instance();
  try {
    await run();
    expect(db.prepare("SELECT user_id FROM uploads").all()).toEqual([{ user_id: "a" }]);
    expect(db.prepare("SELECT user_id FROM upload_sources").all()).toEqual([{ user_id: "a" }]);
    expect(backups()).toEqual([
      {
        libraries: 2,
        error: null,
      },
    ]);
  } finally {
    db.close();
  }
});

it("runs backups even if prior cleanup fails and still rejects the scheduled run", async () => {
  const { db, env, run, backups } = instance();
  try {
    const accounts = {
      batch: (statements: D1PreparedStatement[]) => env.ACCOUNTS.batch(statements),
      prepare: (sql: string) => {
        if (/FROM uploads/u.test(sql)) {
          throw new Error("D1_ERROR: overloaded");
        }
        return env.ACCOUNTS.prepare(sql);
      },
    } as unknown as D1Database;
    await expect(
      run({
        ...env,
        ACCOUNTS: accounts,
      }),
    ).rejects.toThrow("D1_ERROR: overloaded");
    expect(backups()).toEqual([
      {
        libraries: 2,
        error: null,
      },
    ]);
  } finally {
    db.close();
  }
});
