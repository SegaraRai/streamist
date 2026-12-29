import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";

import type { LibraryChanges } from "@streamist/core/api";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: vi.fn(),
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class extends Error {} }));

type Opened = Awaited<ReturnType<typeof openLibrary>>;

/** An instance whose one account has a small library, and a backup of it. */
async function instance() {
  const accounts = openAccountsDb();
  const userId = randomUUIDv7();
  accounts.exec(`INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
    VALUES ('${userId}','owner','Owner','${userId}',1,1,1)`);
  const backups = new Map<string, Uint8Array<ArrayBuffer>>();
  const deleted: string[] = [];
  const disconnected: string[] = [];
  const libraries = new Map<string, Opened>();
  const env = {
    APP_ORIGIN: "https://streamist.example",
    STAGE: "production",
    RESTORE_TOKEN: "restore-token",
    ACCOUNTS: fakeD1(accounts),
    LIBRARY_CACHE: {
      get: async () => null,
      put: async () => {},
    },
    BACKUPS: {
      get: async (key: string) => {
        const bytes = backups.get(key);
        return bytes ? { body: new Blob([bytes]).stream() } : null;
      },
      list: async ({ prefix }: { prefix: string }) => ({
        objects: [...backups]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({ key, size: bytes.length, uploaded: new Date(0) })),
        truncated: false,
      }),
    },
    MEDIA: {
      delete: async (key: string) => void deleted.push(key),
      list: async () => ({ objects: [], truncated: false }),
    },
    PLAYBACK: {
      getByName: (name: string) => ({
        libraryChanged: async () => {},
        disconnect: async () => void disconnected.push(name),
      }),
    },
  } as unknown as Env;
  const open = async (name: string) => {
    const opened = await openLibrary({ name, env });
    Object.assign(opened.library.ctx.storage, {
      getCurrentBookmark: async () => "bookmark",
      deleteAll: async () => {
        for (const { type, name: dropped } of opened.db
          .prepare(
            "SELECT type, name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
          )
          .all() as { type: string; name: string }[]) {
          opened.db.exec(
            `PRAGMA foreign_keys=OFF; DROP ${type} "${dropped}"; PRAGMA foreign_keys=ON`,
          );
        }
        opened.library.ctx.storage.kv.delete("restore");
      },
    });
    libraries.set(name, opened);
    return opened;
  };
  const original = await open(userId);
  // Opened ahead, as getByName answers at once.
  const restoredName = `${userId}:restored`;
  const restored = await open(restoredName);
  Object.assign(env, {
    LIBRARIES: {
      getByName: (name: string) => libraries.get(name)!.library,
    },
  });

  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const record = {
    userId,
    revision: 0,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
  const [artistId, albumId, trackId, playlistId] = Array.from({ length: 4 }, () => randomUUIDv7());
  const importBatch = (batchId: string, entities: object[]) =>
    original.library.importLibraryBatch({
      batchId,
      userId,
      batch: {
        entities,
      },
    });
  data(
    await importBatch("library", [
      {
        entityType: "artist",
        id: artistId,
        name: "Artist",
        ...record,
      },
      {
        entityType: "album",
        id: albumId,
        // Text that looks like what separates the tables of a backup.
        title: '"]},{"name":"x","sql":"","rows":[\n]}]}',
        description: "あ]}]}",
        credits: [{ artistId, role: "primary" }],
        ...record,
      },
    ]),
  );
  createTrack(original.library, {
    userId,
    revision: original.library.revision(),
    track: {
      id: trackId!,
      albumId: albumId!,
      artistId: artistId!,
    },
    analysis: audioAnalysis(),
  });
  data(
    await importBatch("playlist", [
      {
        entityType: "playlist",
        id: playlistId,
        title: "Playlist",
        entries: [
          { id: randomUUIDv7(), trackId },
          { id: randomUUIDv7(), trackId },
        ],
        ...record,
      },
    ]),
  );
  // Whatever first reads the profiles makes the owner's, as the notice shortly after an import does.
  // Made here, it cannot appear between a backup and what the backup is compared with.
  original.library.profiles(caller);
  data(original.library.savePolicy({ text: "Keep names as printed.", baseVersion: 0 }));
  const prefix = `backups/production/users/${userId}/library/`;
  const key = `${prefix}one.json.gz`;
  const backup = async () =>
    new Uint8Array(await new Response((await original.library.backup()).body).arrayBuffer());
  backups.set(key, await backup());

  const request = async (method: string, path: string, body?: object, token = "restore-token") => {
    const response = await app.request(
      `https://streamist.example/internal/restore/users/${path}`,
      {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      },
      env,
    );
    return { status: response.status, body: await response.json<any>() };
  };
  const inUse = () =>
    (accounts.prepare("SELECT durable_object_name AS name FROM users").get() as { name: string })
      .name;
  return {
    env,
    userId,
    caller,
    record,
    original,
    restored,
    restoredName,
    backups,
    prefix,
    key,
    deleted,
    disconnected,
    importBatch,
    request,
    inUse,
    trackId: trackId!,
  };
}

/** Every row and definition of a library's database. */
function contents({ db }: Opened) {
  const schema = db
    .prepare(
      "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all() as { type: string; name: string; sql: string }[];
  return {
    schema,
    rows: Object.fromEntries(
      schema
        .filter(({ type }) => type === "table")
        .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
    ),
  };
}

it("restores a backup into a new library identically and supports activating and rolling back", async () => {
  const t = await instance();
  const before = contents(t.original);
  const path = `${t.userId}/libraries/${t.restoredName}`;

  const found = await t.request("GET", "owner");
  expect(found.body.data).toMatchObject({
    id: t.userId,
    library: {
      name: t.userId,
      answers: true,
      held: false,
    },
    backups: [{ key: t.key }],
  });

  const loaded = await t.request("PUT", path, {
    backup: t.key,
  });
  expect(loaded).toMatchObject({
    status: 200,
    body: {
      data: {
        rows: {
          records: before.rows.records!.length,
        },
      },
    },
  });
  const after = contents(t.restored);
  expect(after).toEqual(before);
  expect(after.rows.library_policy).toMatchObject([{ text: "Keep names as printed." }]);
  // The order of a playlist is kept as BLOBs.
  expect(JSON.stringify(after.rows)).toBe(JSON.stringify(before.rows));
  expect(t.inUse()).toBe(t.userId);

  expect((await t.request("GET", path)).body.data).toMatchObject({
    inUse: false,
    ready: true,
    held: true,
    check: { danglingPlaylistEntries: 0 },
  });

  // Later edits belong to the library in use alone, whose revision moves on.
  data(
    await t.importBatch("later", [
      {
        entityType: "artist",
        id: randomUUIDv7(),
        name: "Later",
        ...t.record,
      },
    ]),
  );
  const seen = t.original.library.revision();
  const activated = await t.request("POST", `${path}/activate`, {});
  expect(activated.body.data).toMatchObject({
    name: t.restoredName,
    previous: t.userId,
  });
  expect(t.inUse()).toBe(t.restoredName);
  expect(t.disconnected).toContain(t.userId);
  // A device synced to the previous library performs a full resync regardless of its cursor.
  const position = { copy: "", cursor: 0, revision: 0, seen: "" };
  const step = async (library: LibraryDurableObject, name: string, from: typeof position) =>
    (await (await library.changes(t.caller, name, from)).json<{ data: LibraryChanges }>()).data;
  const { copy, cursor } = await step(t.original.library, "original", position);
  const pulled = await step(t.restored.library, "restored", {
    ...position,
    copy,
    cursor: cursor + 1_000,
    revision: seen,
  });
  expect(pulled.restart).toBe(true);
  expect(pulled.entities.some(({ id }) => id === t.trackId)).toBe(true);
  expect(pulled.entities.some((e) => e.entityType === "artist" && e.name === "Later")).toBe(false);

  // The library in use cannot be deleted; going back moves the revision on once more.
  expect((await t.request("DELETE", path)).status).toBe(409);
  const last = t.restored.library.revision();
  await t.request("POST", `${t.userId}/libraries/${t.userId}/activate`, {});
  expect(t.inUse()).toBe(t.userId);
  expect(t.original.library.revision()).toBeGreaterThan(last);
  expect((await t.request("DELETE", path)).body.data).toEqual({ deleted: t.restoredName });
  expect((await t.request("GET", path)).status).toBe(404);
});

it("does not delete R2 media objects from an inactive or held library", async () => {
  const t = await instance();
  const queue = `INSERT INTO deletion_outbox(object_key, reason, next_attempt_at) VALUES ('old.flac', 'test', 0)`;
  t.original.db.exec(queue);
  const path = `${t.userId}/libraries/${t.restoredName}`;
  await t.request("PUT", path, {
    backup: t.key,
  });
  await t.original.library.alarm();
  expect(data(await t.original.library.reconcileDeletions())).toMatchObject({
    remaining: 1,
  });
  expect(t.deleted).toEqual([]);

  await t.request("POST", `${path}/activate`, {});
  await t.original.library.alarm();
  expect(t.deleted).toEqual([]);
  t.restored.db.exec(queue);
  expect(data(await t.restored.library.reconcileDeletions())).toMatchObject({
    deleted: 1,
  });
});

it("migrates a restored backup from an earlier schema to the latest schema", async () => {
  const t = await instance();
  t.backups.set(
    t.key,
    new Uint8Array(readFileSync(new URL("fixtures/library-26.json.gz", import.meta.url))),
  );
  const path = `${t.userId}/libraries/${t.restoredName}`;
  expect((await t.request("PUT", path, { backup: t.key })).status).toBe(200);
  expect(contents(t.restored).schema).toEqual(contents(t.original).schema);
});

/** Lays a backup out in lines, as `backup` writes it. */
function format({
  tables,
  ...head
}: {
  tables: {
    name: string;
    sql: string;
    rows: object[];
  }[];
}) {
  const written = tables.map(
    ({ name, sql, rows }) =>
      `{"name":${JSON.stringify(name)},"sql":${JSON.stringify(sql)},"rows":[${rows
        .map((row) => `\n${JSON.stringify(row)}`)
        .join(",")}]}`,
  );
  return `${JSON.stringify(head).slice(0, -1)},"tables":[${written.join(",")}]}\n`;
}

it("rejects corrupted backups, cleans up staged state, and leaves the active library unchanged", async () => {
  const t = await instance();
  const path = `${t.userId}/libraries/${t.restoredName}`;
  const text = gunzipSync(t.backups.get(t.key)!).toString("utf8");
  const parsed = JSON.parse(text);
  expect(format(parsed)).toBe(text);

  const damaged = (change: (backup: typeof parsed) => void) => {
    const copy = JSON.parse(text);
    change(copy);
    return format(copy);
  };
  const rowsOf = (backup: typeof parsed, name: string) =>
    backup.tables.find((table: { name: string }) => table.name === name);
  const cases: [string, RegExp][] = [
    [text.slice(0, text.lastIndexOf("\n", text.length - 2) + 1), /cut off/u],
    ["{}\n", /not a library backup/u],
    [
      damaged((backup) => {
        const tracks = rowsOf(backup, "tracks");
        tracks.rows = tracks.rows.filter((row: { id: string }) => row.id !== t.trackId);
      }),
      /refers to one that is missing|FOREIGN KEY/u,
    ],
    [
      damaged((backup) => {
        const { rows } = rowsOf(backup, "records");
        rows.find((row: { id: string }) => row.id === t.trackId).deleted = 1;
      }),
      /do not agree on/u,
    ],
    [
      damaged((backup) => {
        rowsOf(backup, "schema_migrations").rows.push({
          version: 9_999,
          applied_at: 1,
        });
      }),
      /newer release/u,
    ],
  ];
  for (const [content, message] of cases) {
    t.backups.set(t.key, gzipSync(content));
    const refused = await t.request("PUT", path, {
      backup: t.key,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toMatch(message);
    expect(t.restored.library.revision()).toBe(0);
    expect((await t.request("POST", `${path}/activate`, {})).status).toBe(404);
  }
  expect(t.inUse()).toBe(t.userId);

  // The same name takes a good backup afterwards, once.
  t.backups.set(t.key, gzipSync(text));
  expect((await t.request("PUT", path, { backup: t.key })).status).toBe(200);
  expect((await t.request("PUT", path, { backup: t.key })).status).toBe(409);
});

it("requires ignoreCurrent when the active library is unreachable during restore", async () => {
  const t = await instance();
  const path = `${t.userId}/libraries/${t.restoredName}`;
  Object.assign(t.original.library, {
    hold: () => Promise.reject(new Error("broken")),
  });
  expect((await t.request("PUT", path, { backup: t.key })).status).toBe(503);
  const ignoreCurrent = true;
  expect((await t.request("PUT", path, { backup: t.key, ignoreCurrent })).status).toBe(200);
  expect((await t.request("POST", `${path}/activate`, { ignoreCurrent })).status).toBe(200);
  expect(t.inUse()).toBe(t.restoredName);
});

it("takes only the restore token, the account's names and its own backups", async () => {
  const t = await instance();
  const path = `${t.userId}/libraries/${t.restoredName}`;
  Object.assign(t.env, { BOOTSTRAP_TOKEN: "bootstrap" });
  expect((await t.request("GET", "owner", undefined, "bootstrap")).status).toBe(401);
  const load = { backup: t.key };
  expect((await t.request("PUT", `${t.userId}/libraries/other:x`, load)).status).toBe(400);
  expect((await t.request("PUT", `${t.userId}/libraries/${t.userId}`, load)).status).toBe(400);
  expect((await t.request("PUT", path, { backup: "backups/production/users/x" })).status).toBe(400);
  expect((await t.request("PUT", path, { backup: `${t.prefix}none` })).status).toBe(404);
  expect((await t.request("POST", `${t.userId}/libraries/other:x/activate`, {})).status).toBe(404);
  delete t.env.RESTORE_TOKEN;
  expect((await t.request("GET", "owner")).status).toBe(404);
});
