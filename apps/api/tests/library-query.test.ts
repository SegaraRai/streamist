import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import {
  PublicLibraryEntitySchema,
  type LibraryQueryResult,
  type PublicLibraryEntity,
} from "@streamist/core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryQuerySandbox } from "../src/library/query-sandbox.ts";
import type { LibraryCaller } from "../src/library/types.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const record = {
  revision: 1,
  createdAt: "2026-07-31T00:00:00.000Z",
  updatedAt: "2026-07-31T00:00:00.000Z",
};
const id = (suffix: string) => `0198f4ec-7bb9-7000-8000-${suffix.padStart(12, "0")}`;
const parse = (value: unknown): PublicLibraryEntity => PublicLibraryEntitySchema.parse(value);
const artist = parse({
  entityType: "artist",
  id: id("1"),
  name: "Artist",
  artwork: null,
  heroBackground: null,
  ...record,
});
const bgm = parse({ entityType: "tag", id: id("2"), name: "BGM", ...record });
const live = parse({ entityType: "tag", id: id("3"), name: "Live", ...record });
const album = parse({
  entityType: "album",
  id: id("10"),
  title: "Soundtrack",
  releaseDate: { value: "1998-01-01", precision: "year" },
  credits: [{ artistId: artist.id, role: "primary" }],
  tagIds: [bgm.id],
  artwork: null,
  analysis: { integratedLufs: null, truePeakDbtp: null, trackCount: 2 },
  ...record,
});
const track = (suffix: string, extra: Record<string, unknown> = {}) =>
  parse({
    entityType: "track",
    id: id(suffix),
    title: `Track ${suffix}`,
    albumId: album.id,
    credits: [{ artistId: artist.id, role: "primary" }],
    trackNumber: Number(suffix),
    durationMs: 60_000,
    sourceFile: null,
    variants: [],
    analysis: {
      algorithm: "streamist-audio-analysis/1",
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRangeLu: null,
      audibleStartMs: null,
      audibleEndMs: null,
      mono: false,
    },
    ...record,
    ...extra,
  });
const opening = track("20");
const encore = track("21", {
  releaseDate: { value: "2001-05-01", precision: "month" },
  tagIds: [live.id, bgm.id],
});

const caller: LibraryCaller = {
  userId: id("99"),
  ownerName: "Owner",
  profileId: null,
  mediaOrigin: null,
};

/** A Durable Object state over in-memory SQLite, with cursors as the runtime gives them. */
function sandboxState(db: DatabaseSync) {
  const writes: string[] = [];
  const exec = (sql: string, ...args: SQLInputValue[]) => {
    const statement = db.prepare(sql);
    const columnNames = statement.columns().map((column) => column.name);
    if (!columnNames.length) {
      statement.run(...args);
      writes.push(sql);
      const empty: unknown[] = [];
      return Object.assign(empty, {
        columnNames,
        toArray: () => [],
        raw: () => [][Symbol.iterator](),
      });
    }
    return {
      columnNames,
      toArray: () => statement.all(...args),
      raw: () => {
        statement.setReturnArrays(true);
        return statement.iterate(...args);
      },
    };
  };
  const state = {
    blockConcurrencyWhile: (init: () => Promise<void>) => init(),
    storage: {
      sql: {
        databaseSize: 0,
        exec,
      },
      transactionSync<T>(fn: () => T): T {
        db.exec("BEGIN");
        try {
          const result = fn();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
  } as unknown as DurableObjectState;
  return { state, writes };
}

type Changes = {
  mode: "delta" | "snapshot";
  entities: PublicLibraryEntity[];
  deleted: { entityType: string; id: string }[];
  revision: number;
};

let db: DatabaseSync;
let writes: string[];
let changes: Changes;
let sync: ReturnType<typeof vi.fn>;
let sandbox: LibraryQuerySandbox;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const made = sandboxState(db);
  writes = made.writes;
  changes = {
    mode: "snapshot",
    entities: [artist, bgm, live, album, opening, encore],
    deleted: [],
    revision: 5,
  };
  sync = vi.fn(async (_caller: LibraryCaller, cursor: { after: string }) =>
    Number(cursor.after) === changes.revision
      ? { ok: true, data: { mode: "delta", entities: [], deleted: [], revision: changes.revision } }
      : { ok: true, data: changes },
  );
  const env = {
    LIBRARIES: { getByName: (name: string) => (name === "library" ? { sync } : null) },
  } as unknown as Env;
  sandbox = new LibraryQuerySandbox(made.state, env);
});

async function query(sql: string) {
  return sandbox.query({ library: "library", caller, sql });
}

async function rows(sql: string): Promise<LibraryQueryResult> {
  const result = await query(sql);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.data;
}

describe("library query sandbox", () => {
  it("answers from the profile's snapshot, with album values the tracks inherit", async () => {
    const answer = await rows(
      "SELECT id AS track_id, release_year, release_date_from_album FROM tracks ORDER BY track_number",
    );
    expect(sync).toHaveBeenCalledWith(caller, { after: "0", limit: "1000" });
    expect(answer).toEqual({
      revision: 5,
      columns: ["track_id", "release_year", "release_date_from_album"],
      rows: [
        [opening.id, 1998, 1],
        [encore.id, 2001, 0],
      ],
      idColumns: [{ column: "track_id", kind: "track" }],
      truncated: false,
    });
    expect(
      (await rows("SELECT track_id, tag_id, inherited FROM track_tags ORDER BY track_id, tag_id"))
        .rows,
    ).toEqual([
      [opening.id, bgm.id, 1],
      [encore.id, bgm.id, 0],
      [encore.id, live.id, 0],
    ]);
  });

  it("rewrites only what changed, and removes what the library no longer shows", async () => {
    await rows("SELECT 1");
    writes.length = 0;
    changes = {
      mode: "delta",
      entities: [track("20", { title: "Renamed", revision: 2 })],
      deleted: [{ entityType: "track", id: encore.id }],
      revision: 6,
    };
    expect((await rows("SELECT title FROM tracks")).rows).toEqual([["Renamed"]]);
    expect(writes.some((sql) => sql.includes("INTO albums"))).toBe(false);

    // A profile's library always comes whole: unchanged records are not written again.
    writes.length = 0;
    changes = { mode: "snapshot", entities: [artist, album, opening], deleted: [], revision: 7 };
    expect((await rows("SELECT count(*) FROM tags")).rows).toEqual([[0]]);
    expect(writes.some((sql) => sql.includes("INTO albums"))).toBe(false);
    expect(writes.some((sql) => sql.includes("INTO track_rows"))).toBe(true);
  });

  it("does not ask for changes again while the library has none", async () => {
    await rows("SELECT 1");
    await rows("SELECT 2");
    expect(sync).toHaveBeenLastCalledWith(caller, { after: "5", limit: "1000" });
    expect(writes.filter((sql) => sql.includes("UPDATE sandbox_state"))).toHaveLength(1);
  });

  it("refuses a WITH statement that writes and keeps the tables", async () => {
    expect(await query("WITH gone AS (SELECT 1) DELETE FROM tags RETURNING id")).toMatchObject({
      ok: false,
      code: "invalid_query",
    });
    expect((await rows("SELECT count(*) AS tags FROM tags")).rows).toEqual([[2]]);
  });

  it("stops at the row limit and says so", async () => {
    const answer = await rows(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) SELECT i FROM n",
    );
    expect(answer.rows).toHaveLength(1_000);
    expect(answer.truncated).toBe(true);
  });

  it("explains a query it cannot run", async () => {
    expect(await query("SELECT 1; DELETE FROM tags")).toMatchObject({
      ok: false,
      status: 400,
      code: "invalid_query",
    });
    expect(await query("SELECT nope FROM tracks")).toMatchObject({
      ok: false,
      status: 400,
      code: "invalid_query",
      message: expect.stringContaining("nope"),
    });
  });

  it("answers the library's refusal", async () => {
    sync.mockResolvedValueOnce({ ok: false, status: 404, message: "No such profile" });
    expect(await query("SELECT 1")).toEqual({ ok: false, status: 404, message: "No such profile" });
  });
});
