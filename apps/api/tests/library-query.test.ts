import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { PublicLibraryEntitySchema, type PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryQueryResult, LibrarySqlExtras } from "@streamist/core/library-sql";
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
let extras: Record<string, LibrarySqlExtras>;
const sqlExtras = async (ids: readonly string[]) =>
  Object.fromEntries(Object.entries(extras).filter(([entityId]) => ids.includes(entityId)));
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
  extras = {};
  sync = vi.fn(async (_caller: LibraryCaller, cursor: { after: number }) =>
    cursor.after === changes.revision
      ? { ok: true, data: { mode: "delta", entities: [], deleted: [], revision: changes.revision } }
      : { ok: true, data: changes },
  );
  env = {
    LIBRARIES: { getByName: (name: string) => (name === "library" ? { sync, sqlExtras } : null) },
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
  it("queries the profile snapshot including album-inherited release dates and tags", async () => {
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

  it("counts distinct discs per album and deduplicates shared source files across tracks", async () => {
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

  it("updates album artwork_id as artwork images are added or cleared", async () => {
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

  it("exposes track text metadata omitted from snapshots and updates when only text changes", async () => {
    const none = { sha256: null, crc32: null };
    extras = {
      [opening.id]: {
        ...none,
        track: {
          lyricsKind: "lrc",
          hasComment: true,
          sourceTags: '{"title":"Opening (file)"}',
          signal: null,
        },
      },
    };
    const sql =
      "SELECT lyrics_kind, has_comment, source_tags ->> '$.title' FROM tracks ORDER BY track_number";
    expect((await rows(sql)).rows).toEqual([
      ["lrc", 1, "Opening (file)"],
      [null, 0, null],
    ]);
    extras = {
      [opening.id]: {
        ...none,
        track: { lyricsKind: "plain", hasComment: false, sourceTags: null, signal: null },
      },
    };
    changes = { mode: "delta", entities: [opening], deleted: [], revision: 6 };
    expect((await rows(sql)).rows[0]).toEqual(["plain", 0, null]);
  });

  it("exposes file digests and signal measurements of tracks and attachments", async () => {
    const file = (suffix: string, kind: string) => ({
      filename: `file ${suffix}`,
      mediaType: "application/octet-stream",
      byteSize: 400,
      kind,
      downloadPath: `/media/source/${id(suffix)}`,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    const attachment = parse({
      entityType: "attachment",
      id: id("60"),
      name: "rip.log",
      albumId: album.id,
      sourceFile: file("61", "supplemental"),
      ...record,
    });
    changes.entities = [
      artist,
      album,
      track("20", { sourceFile: file("50", "audio") }),
      track("21"),
      attachment,
    ];
    extras = {
      [opening.id]: {
        sha256: "a".repeat(64),
        crc32: 0xab_cdef,
        track: {
          lyricsKind: null,
          hasComment: false,
          sourceTags: null,
          signal: {
            mono: false,
            sampleRate: 44_100,
            channels: 2,
            pcmSha256: "b".repeat(64),
            samplePeakDbfs: -0.1,
            clippedSamples: 9,
            clipEvents: 2,
            effectiveBitDepth: 16,
          },
        },
      },
      [attachment.id]: { sha256: "c".repeat(64), crc32: 0xffff_ffff },
    };
    expect((await rows("SELECT sha256, crc32, created_at FROM source_files")).rows).toEqual([
      ["a".repeat(64), "00abcdef", record.createdAt],
    ]);
    expect(
      (
        await rows(
          "SELECT pcm_sha256, sample_peak_dbfs, clipped_samples, clip_events, effective_bit_depth, stereo_correlation FROM tracks ORDER BY track_number",
        )
      ).rows,
    ).toEqual([
      ["b".repeat(64), -0.1, 9, 2, 16, null],
      [null, null, null, null, null, null],
    ]);
    expect((await rows("SELECT file_sha256, file_crc32 FROM attachments")).rows).toEqual([
      ["c".repeat(64), "ffffffff"],
    ]);
  });

  it("rewrites only modified entities and deletes removed entities on sync", async () => {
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

  it("skips rewriting sandbox tables when the library revision has not changed", async () => {
    await rows("SELECT 1");
    await rows("SELECT 2");
    expect(sync).toHaveBeenLastCalledWith(caller, {
      after: 5,
      limit: 1_000,
    });
    expect(writes.filter((sql) => sql.includes("UPDATE sandbox_state"))).toHaveLength(1);
  });

  it("rejects mutating WITH statements and preserves sandbox tables", async () => {
    expect(await query("WITH gone AS (SELECT 1) DELETE FROM tags RETURNING id")).toMatchObject({
      ok: false,
      code: "invalid_query",
    });
    expect((await rows("SELECT count(*) AS tags FROM tags")).rows).toEqual([[2]]);
  });

  it("truncates results at the row limit and sets truncated to true", async () => {
    const answer = await rows(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) SELECT i FROM n",
    );
    expect(answer.rows).toHaveLength(1_000);
    expect(answer.truncated).toBe(true);
  });

  it("returns invalid_query errors for multi-statement or malformed SQL", async () => {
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

  it("reuses persisted sandbox tables across Durable Object restarts", async () => {
    await rows("SELECT 1");
    sandbox = new LibraryQuerySandbox(sandboxState(db).state, env);
    expect((await rows("SELECT count(*) FROM tags")).rows).toEqual([[2]]);
    expect(sync).toHaveBeenLastCalledWith(caller, {
      after: 5,
      limit: 1_000,
    });
  });

  it("tells a track's own language from its album's", async () => {
    changes.entities = [
      artist,
      bgm,
      live,
      { ...album, language: "ja" } as PublicLibraryEntity,
      opening,
      { ...encore, language: "en" } as PublicLibraryEntity,
    ];
    expect(
      (await rows("SELECT id, language, language_from_album FROM tracks ORDER BY track_number"))
        .rows,
    ).toEqual([
      [opening.id, "ja", 1],
      [encore.id, "en", 0],
    ]);
  });

  it("rebuilds sandbox tables when the stored schema version is outdated", async () => {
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

  it("returns query_unavailable when sandbox tables are older than the requested revision", async () => {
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

describe("library query sandbox with play history", () => {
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
      sqlExtras,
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

  it("syncs play history incrementally and resets when history version changes", async () => {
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

  it("aggregates transferred play segments and counts skips only for uncounted plays", async () => {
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

  it("omits play history tables without history:read scope and hints the required scope", async () => {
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

  it("routes only tokens with history:read to the history-enabled sandbox", async () => {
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

  it("executes a valid SQL query and returns rows", async () => {
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({
      status: 200,
      body: { ok: true, data: { revision: 5, rows: [[1]] } },
    });
  });

  it("returns 503 query_unavailable instead of invalid_query when catchUp fails", async () => {
    sync.mockRejectedValueOnce(new Error("table artists has no column named language"));
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({
      status: 503,
      body: { error: { code: "query_unavailable" } },
    });
    expect(JSON.stringify(logged.mock.calls)).toContain("library.query_catch_up_failed");
    // The next query tries again.
    expect(await post("SELECT count(*) FROM artists")).toMatchObject({ status: 200 });
  });

  it("returns 422 query_timeout when the platform terminates the query", async () => {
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

it("deletes an idle sandbox replica after 24 hours and recreates it on the next query", async () => {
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
