import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { PublicLibraryEntitySchema, type PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryQueryResult, TrackTexts } from "@streamist/core/library-sql";
import { PlaySchema, type Play } from "@streamist/core/playback";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import type { HistoryCursor, playsAfter } from "../src/library/plays.ts";
import { LibraryQuerySandbox, querySandboxName } from "../src/library/query-sandbox.ts";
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
  WorkflowEntrypoint: Object,
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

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
function sandboxState(db: DatabaseSync, name = "library/owner") {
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
    id: { name },
    blockConcurrencyWhile: (init: () => Promise<void>) => init(),
    storage: {
      sql: {
        databaseSize: 0,
        exec,
      },
      setAlarm: async (time: number) => {
        alarm = time;
      },
      deleteAll: async () => {
        for (const type of ["view", "table"]) {
          for (const { name: object } of db
            .prepare("SELECT name FROM sqlite_schema WHERE type = ? AND name NOT LIKE 'sqlite%'")
            .all(type)) {
            db.exec(`DROP ${type} "${String(object)}"`);
          }
        }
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
/** When the copy last asked to be woken. */
let alarm: number | null;
let writes: string[];
let changes: Changes;
let sync: ReturnType<typeof vi.fn>;
let texts: Record<string, TrackTexts>;
const trackTexts = async (ids: readonly string[]) =>
  Object.fromEntries(Object.entries(texts).filter(([trackId]) => ids.includes(trackId)));
let env: Env;
let sandbox: LibraryQuerySandbox;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  alarm = null;
  const made = sandboxState(db);
  writes = made.writes;
  changes = {
    mode: "snapshot",
    entities: [artist, bgm, live, album, opening, encore],
    deleted: [],
    revision: 5,
  };
  texts = {};
  sync = vi.fn(async (_caller: LibraryCaller, cursor: { after: number }) =>
    cursor.after === changes.revision
      ? { ok: true, data: { mode: "delta", entities: [], deleted: [], revision: changes.revision } }
      : { ok: true, data: changes },
  );
  env = {
    LIBRARIES: { getByName: (name: string) => (name === "library" ? { sync, trackTexts } : null) },
  } as unknown as Env;
  sandbox = new LibraryQuerySandbox(made.state, env);
});

async function query(sql: string) {
  const revision = await sandbox.catchUp({
    library: "library",
    caller,
  });
  return sandbox.query({
    sql,
    revision,
  });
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
    expect(sync).toHaveBeenCalledWith(caller, { after: 0, limit: 1_000 });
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

  it("counts discs by their tracks, and a file once however many tracks share it", async () => {
    const sourceFile = {
      filename: "disc.flac",
      mediaType: "audio/flac",
      byteSize: 400,
      kind: "audio",
      downloadPath: `/media/source/${id("50")}`,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    changes.entities = [
      artist,
      album,
      track("20", { sourceFile }),
      track("21", { sourceFile, discNumber: 2 }),
    ];
    expect((await rows("SELECT disc_count, artwork_id FROM albums")).rows).toEqual([[2, null]]);
    expect((await rows("SELECT SUM(file_byte_size) FROM tracks")).rows).toEqual([[800]]);
    expect((await rows("SELECT SUM(byte_size), SUM(track_count) FROM source_files")).rows).toEqual([
      [400, 2],
    ]);
  });

  it("finds albums by their artwork as it comes and goes", async () => {
    const palette = {
      algorithm: "oklab-kmeans-v1",
      dominant: "#000000",
      accent: "#000000",
      swatches: [{ hex: "#000000", population: 1, x: 0, y: 0, lightness: 0, chroma: 0, hue: 0 }],
    };
    const image = (role: "artwork" | null) =>
      parse({
        entityType: "image",
        id: id("40"),
        name: "Cover",
        owner: { type: "album", id: album.id },
        role,
        width: 600,
        height: 600,
        palette,
        preview: {
          id: id("40"),
          sources: [{ src: "/media/image/x", width: 600, height: 600 }],
          width: 600,
          height: 600,
          palette,
        },
        ...record,
      });
    const without = "SELECT count(*) FROM albums WHERE artwork_id IS NULL";
    expect((await rows(without)).rows).toEqual([[1]]);
    changes = { mode: "delta", entities: [image("artwork")], deleted: [], revision: 6 };
    expect((await rows(without)).rows).toEqual([[0]]);
    expect((await rows("SELECT width FROM images")).rows).toEqual([[600]]);
    changes = { mode: "delta", entities: [image(null)], deleted: [], revision: 7 };
    expect((await rows(without)).rows).toEqual([[1]]);
  });

  it("tells the texts that the snapshot leaves out, also when only they change", async () => {
    texts = {
      [opening.id]: {
        lyricsKind: "lrc",
        hasComment: true,
        sourceTags: '{"title":"Opening (file)"}',
      },
    };
    const sql =
      "SELECT lyrics_kind, has_comment, source_tags ->> '$.title' FROM tracks ORDER BY track_number";
    expect((await rows(sql)).rows).toEqual([
      ["lrc", 1, "Opening (file)"],
      [null, 0, null],
    ]);
    texts = { [opening.id]: { lyricsKind: "plain", hasComment: false, sourceTags: null } };
    changes = { mode: "delta", entities: [opening], deleted: [], revision: 6 };
    expect((await rows(sql)).rows[0]).toEqual(["plain", 0, null]);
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
    expect(writes.some((sql) => sql.includes("INTO album_rows"))).toBe(false);

    // A profile's library always comes whole: unchanged records are not written again.
    writes.length = 0;
    changes = {
      mode: "snapshot",
      entities: [artist, album, opening],
      deleted: [],
      revision: 7,
    };
    expect((await rows("SELECT count(*) FROM tags")).rows).toEqual([[0]]);
    expect(writes.some((sql) => sql.includes("INTO album_rows"))).toBe(false);
    expect(writes.some((sql) => sql.includes("INTO track_rows"))).toBe(true);
  });

  it("does not ask for changes again while the library has none", async () => {
    await rows("SELECT 1");
    await rows("SELECT 2");
    expect(sync).toHaveBeenLastCalledWith(caller, {
      after: 5,
      limit: 1_000,
    });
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

  it("keeps its copy when it starts again", async () => {
    await rows("SELECT 1");
    sandbox = new LibraryQuerySandbox(sandboxState(db).state, env);
    expect((await rows("SELECT count(*) FROM tags")).rows).toEqual([[2]]);
    expect(sync).toHaveBeenLastCalledWith(caller, {
      after: 5,
      limit: 1_000,
    });
  });

  it("builds a copy with other tables again, whatever number it was given", async () => {
    // What the first release left: no languages, and a version that was not raised with them.
    db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE sandbox_state (version INTEGER NOT NULL, revision INTEGER NOT NULL);
      INSERT INTO sandbox_state VALUES (1, 5);
      CREATE TABLE sandbox_fingerprints (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) WITHOUT ROWID;
      INSERT INTO sandbox_fingerprints VALUES ('artist:${artist.id}', 'old');
      CREATE TABLE artists (id TEXT, name TEXT, PRIMARY KEY (id)) WITHOUT ROWID;
      INSERT INTO artists VALUES ('${artist.id}', 'Old');
      CREATE TABLE albums (id TEXT, release_date TEXT, PRIMARY KEY (id)) WITHOUT ROWID;
      CREATE TABLE track_rows (id TEXT, album_id TEXT, PRIMARY KEY (id)) WITHOUT ROWID;
      CREATE VIEW tracks AS SELECT t.id, a.release_date FROM track_rows t LEFT JOIN albums a ON a.id = t.album_id;
    `);
    sandbox = new LibraryQuerySandbox(sandboxState(db).state, env);
    expect((await rows("SELECT name, language FROM artists")).rows).toEqual([["Artist", null]]);
    expect(sync).toHaveBeenLastCalledWith(caller, {
      after: 0,
      limit: 1_000,
    });
    expect((await rows("SELECT count(*) FROM tracks")).rows).toEqual([[2]]);
  });

  it("does not answer from tables older than the caller caught up with", async () => {
    await rows("SELECT 1");
    expect(
      await sandbox.query({
        sql: "SELECT count(*) FROM tags",
        revision: 6,
      }),
    ).toMatchObject({
      ok: false,
      code: "query_unavailable",
    });
  });

  it("holds a library of thousands of tracks", async () => {
    const range = (length: number) => Array.from({ length }, (_, index) => index);
    const entity = (kind: number, index: number) => id(`${kind}${String(index).padStart(6, "0")}`);
    changes = {
      mode: "snapshot",
      entities: [
        ...range(911).map((index) => ({ ...artist, id: entity(1, index) })),
        ...range(318).map((index) => ({ ...album, id: entity(2, index) })),
        ...range(4_398).map((index) => ({
          ...encore,
          id: entity(3, index),
          albumId: entity(2, index % 318),
        })),
      ] as PublicLibraryEntity[],
      deleted: [],
      revision: 39_402,
    };
    expect(await rows("SELECT count(*) AS artists FROM artists")).toMatchObject({
      revision: 39_402,
      rows: [[911]],
    });
    expect(
      (await rows("SELECT count(*), count(DISTINCT album_id), min(release_year) FROM tracks")).rows,
    ).toEqual([[4_398, 318, 2001]]);
  });
});

describe("library query sandbox with the history", () => {
  const play = (suffix: string, extra: Partial<Play> = {}): Play =>
    PlaySchema.parse({
      id: id(`a${suffix}`),
      playId: `play-${suffix}`,
      trackId: opening.id,
      albumId: album.id,
      trackTitle: "Track 20",
      artistName: "Artist",
      albumTitle: "Soundtrack",
      startedAt: Date.UTC(2026, 11, 24, 20, 30),
      utcOffsetMinutes: 540,
      endedAt: Date.UTC(2026, 11, 24, 20, 31),
      listenedMs: 60_000,
      endPositionMs: 60_000,
      durationMs: 60_000,
      startReason: "selected",
      endReason: "finished",
      userQueued: false,
      shuffled: false,
      contextKind: "album",
      contextId: album.id,
      deviceId: id("98"),
      deviceKind: "web",
      ...extra,
    });
  let steps: ReturnType<typeof playsAfter>[];
  let playsAfterCalls: HistoryCursor[];

  beforeEach(() => {
    steps = [];
    playsAfterCalls = [];
    const library = {
      sync,
      trackTexts,
      playsAfter: async (_caller: LibraryCaller, from: HistoryCursor) => {
        playsAfterCalls.push(from);
        return (
          steps.shift() ?? {
            restart: false,
            plays: [],
            cursor: from,
            more: false,
          }
        );
      },
    };
    env = {
      LIBRARIES: {
        getByName: () => library,
      },
    } as unknown as Env;
    db = new DatabaseSync(":memory:");
    const name = querySandboxName("library", null, true);
    sandbox = new LibraryQuerySandbox(sandboxState(db, name).state, env);
  });

  it("copies the plays a step at a time, and drops them when the history starts over", async () => {
    steps = [
      {
        restart: true,
        plays: [play("1")],
        cursor: {
          version: "0",
          seq: 1,
        },
        more: true,
      },
      {
        restart: false,
        plays: [play("2")],
        cursor: {
          version: "0",
          seq: 2,
        },
        more: false,
      },
    ];
    expect((await rows("SELECT play_id, started_at, started_local FROM plays")).rows).toEqual([
      ["play-1", "2026-12-24T20:30:00.000Z", "2026-12-25T05:30:00"],
      ["play-2", "2026-12-24T20:30:00.000Z", "2026-12-25T05:30:00"],
    ]);
    // The library did not change since, but the history may have.
    steps = [
      {
        restart: true,
        plays: [play("3")],
        cursor: {
          version: "1",
          seq: 3,
        },
        more: false,
      },
    ];
    expect((await rows("SELECT play_id FROM plays")).rows).toEqual([["play-3"]]);
    expect(playsAfterCalls).toEqual([
      { version: "", seq: 0 },
      { version: "0", seq: 1 },
      { version: "0", seq: 2 },
    ]);
  });

  it("counts a play by all its stretches, and a skip only when it does not count", async () => {
    const at = Date.UTC(2026, 11, 24);
    steps = [
      {
        restart: true,
        plays: [
          // Moved to another device halfway: neither stretch counts alone.
          play("1", { playId: "moved", startedAt: at, listenedMs: 20_000, endReason: "transfer" }),
          play("2", { playId: "moved", startedAt: at + 1, listenedMs: 20_000, endReason: "next" }),
          play("3", { startedAt: at + 2, listenedMs: 5_000, endReason: "next" }),
          play("4", { startedAt: at + 3, listenedMs: 5_000, endReason: "replaced" }),
          // Four minutes are enough of a long track.
          play("5", {
            trackId: encore.id as Play["trackId"],
            startedAt: at + 4,
            listenedMs: 240_000,
            durationMs: 3_600_000,
          }),
        ],
        cursor: {
          version: "0",
          seq: 5,
        },
        more: false,
      },
    ];
    const day = "2026-12-24T00:00:00.00";
    expect(
      (
        await rows(
          "SELECT track_id, play_count, skip_count, first_played_at, last_played_at, listened_ms FROM track_plays ORDER BY track_id",
        )
      ).rows,
    ).toEqual([
      [opening.id, 1, 1, `${day}0Z`, `${day}0Z`, 50_000],
      [encore.id, 1, 0, `${day}4Z`, `${day}4Z`, 240_000],
    ]);
  });

  it("holds no plays for a caller without the scope, and says why", async () => {
    db = new DatabaseSync(":memory:");
    const name = querySandboxName("library", null, false);
    sandbox = new LibraryQuerySandbox(sandboxState(db, name).state, env);
    expect(await query("SELECT * FROM plays")).toMatchObject({
      ok: false,
      code: "invalid_query",
      message: expect.stringContaining("history:read"),
    });
    expect(playsAfterCalls).toEqual([]);
  });
});

describe("POST /library/query", () => {
  const row = {
    id: "user",
    username: "owner",
    display_name: "Owner",
    locale: "en",
    created_at: 0,
    updated_at: 0,
    durable_object_name: "library",
    is_owner: 1,
    scope: "library:read",
    client_id: "streamist-cli",
    family_id: "family",
  };
  const statement = {
    bind: () => statement,
    first: async () => row,
    all: async () => ({ results: [row] }),
    run: async () => ({}),
  };
  let asked: string[] = [];
  const post = async (sql: string, stub: Partial<LibraryQuerySandbox> = sandbox) => {
    const bindings = {
      ...env,
      APP_ORIGIN: "https://streamist.example",
      ACCOUNTS: { batch: async () => [], prepare: () => statement },
      LIBRARY_QUERIES: {
        getByName: (name: string) => {
          asked.push(name);
          return stub;
        },
      },
    } as unknown as Env;
    const response = await app.request(
      "https://streamist.example/api/library/query",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${"a".repeat(43)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ sql }),
      },
      bindings,
    );
    return { status: response.status, body: await response.json() };
  };
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    logged.mockRestore();
  });

  it("lets only a token that may read the history query the copy that holds it", async () => {
    asked = [];
    await post("SELECT 1");
    row.scope = "library:read history:read";
    try {
      await post("SELECT 1");
    } finally {
      row.scope = "library:read";
    }
    expect(asked).toEqual(["library/owner", "library/owner/history"]);
  });

  it("answers a query", async () => {
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({
      status: 200,
      body: { ok: true, data: { revision: 5, rows: [[1]] } },
    });
  });

  it("does not blame the query when the tables cannot be brought up to date", async () => {
    sync.mockRejectedValueOnce(new Error("table artists has no column named language"));
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({
      status: 503,
      body: { error: { code: "query_unavailable" } },
    });
    expect(JSON.stringify(logged.mock.calls)).toContain("library.query_catch_up_failed");
    // The next query tries again.
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({ status: 200 });
  });

  it("answers query_timeout when the platform stops the query itself", async () => {
    const stub = {
      catchUp: async () => 5,
      query: async () => {
        throw new Error("Durable Object exceeded its CPU time limit and was reset.");
      },
    };
    expect(await post("SELECT 1", stub)).toMatchObject({
      status: 422,
      body: { error: { code: "query_timeout" } },
    });
    expect(JSON.stringify(logged.mock.calls)).toContain("library.query_failed");
  });
});

it("deletes a copy that is not queried for a day, and makes it again when it is", async () => {
  const titles = async () => {
    const result = await query("SELECT title FROM albums");
    return result.ok ? result.data.rows : result;
  };
  const before = Date.now();
  expect(await titles()).toEqual([["Soundtrack"]]);
  expect(alarm).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);

  await sandbox.alarm();
  expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
  // The object may still be in memory, or start anew.
  expect(await titles()).toEqual([["Soundtrack"]]);
  await sandbox.alarm();
  sandbox = new LibraryQuerySandbox(sandboxState(db).state, env);
  expect(await titles()).toEqual([["Soundtrack"]]);
});
