import { randomUUIDv7 } from "node:crypto";
import { gunzipSync } from "node:zlib";

import { LibrarySnapshotResponseSchema } from "@streamist/core/api";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { sha256Hex } from "../src/utils.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

/** A library with enough text to be sent in several parts, and the cache it is kept in. */
async function largeLibrary() {
  const { db, library: lib } = await openLibrary();
  const cache = new Map<string, ArrayBuffer>();
  const pending: Promise<unknown>[] = [];
  Object.assign(lib, {
    env: {
      LIBRARY_CACHE: {
        get: async (key: string) => cache.get(key) ?? null,
        put: async (key: string, value: ArrayBuffer) => void cache.set(key, value),
      },
    },
  });
  Object.assign(lib.ctx, { waitUntil: (work: Promise<unknown>) => void pending.push(work) });
  Object.assign(lib.ctx.storage, { getCurrentBookmark: async () => "bookmark" });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const record = {
    userId,
    revision: 0,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
  const artistId = randomUUIDv7();
  const albumId = randomUUIDv7();
  const description = `"/media/ is no path here" ${"あ".repeat(15_000)}`;
  data(
    await lib.importLibraryBatch({
      batchId: "library",
      userId,
      batch: {
        entities: [
          { entityType: "artist", id: artistId, name: "Artist", ...record },
          ...[albumId, ...Array.from({ length: 80 }, () => randomUUIDv7())].map((id) => ({
            entityType: "album",
            id,
            title: "Album",
            description,
            credits: [{ artistId, role: "primary" }],
            ...record,
          })),
        ],
      },
    }),
  );
  const trackId = randomUUIDv7();
  createTrack(lib, {
    userId,
    revision: lib.revision(),
    track: { id: trackId, albumId, artistId },
    analysis: audioAnalysis(),
  });
  return { db, lib, caller, cache, pending, description, trackId };
}

const entitiesOf = (json: unknown) => {
  const parsed = LibrarySnapshotResponseSchema.parse(json);
  return parsed.ok ? parsed.data.entities : [];
};

it("streams a large library snapshot in chunks identically from origin, memory, and KV cache", async () => {
  const { db, lib, caller, cache, pending, description } = await largeLibrary();
  try {
    const first = await lib.snapshot(caller);
    const text = await first.text();
    expect(first.headers.get("x-streamist-snapshot-cache")).toBe("origin");
    expect(entitiesOf(JSON.parse(text))).toHaveLength(83);
    expect(lib.deliveredSnapshotCache?.parts.length).toBeGreaterThan(1);

    expect(await (await lib.snapshot(caller)).text()).toBe(text);
    await Promise.all(pending);
    expect(cache.size).toBe(1);
    lib.deliveredSnapshotCache = null;
    const cached = await lib.snapshot(caller);
    expect(cached.headers.get("x-streamist-snapshot-cache")).toBe("kv");
    expect(await cached.text()).toBe(text);

    const native = await lib.snapshot({ ...caller, mediaOrigin: "https://music.example" });
    const album = entitiesOf(await native.json()).find(({ entityType }) => entityType === "album");
    // Rewrite only standalone JSON strings starting with `/media/`, not inline prose mentions.
    expect(album).toMatchObject({ description });
  } finally {
    db.close();
  }
});

it("backs up every table as one gzip file", async () => {
  const { db, lib, trackId } = await largeLibrary();
  try {
    db.exec(`
      CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB);
      CREATE INDEX internal_value ON _cf_KV (value);
      CREATE TABLE __cf_kv (key TEXT PRIMARY KEY, value BLOB);
    `);
    const { body, size, sha256 } = await lib.backup();
    const file = Buffer.from(await new Response(body).arrayBuffer());
    expect({ size, sha256 }).toEqual({ size: file.byteLength, sha256: await sha256Hex(file) });
    const backup = JSON.parse(gunzipSync(file).toString("utf8")) as {
      kind: string;
      schema: { tbl_name: string }[];
      revision: number;
      tables: { name: string; sql: string; rows: Record<string, unknown>[] }[];
    };
    expect(backup).toMatchObject({
      kind: "streamist.library-backup",
      revision: lib.revision(),
      pitrBookmark: "bookmark",
    });
    for (const internal of ["_cf_KV", "__cf_kv"]) {
      expect(backup.schema.map(({ tbl_name }) => tbl_name)).not.toContain(internal);
      expect(backup.tables.map(({ name }) => name)).not.toContain(internal);
    }
    for (const { name, rows } of backup.tables) {
      const { count } = db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get() as {
        count: number;
      };
      expect(rows, name).toHaveLength(count);
    }
    const entities = backup.tables.find(({ name }) => name === "records");
    expect(entities?.rows.some(({ id }) => id === trackId)).toBe(true);
  } finally {
    db.close();
  }
});
