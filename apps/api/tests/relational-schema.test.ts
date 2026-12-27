import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import { LATEST_VERSION, migrate } from "../src/library/migrate.ts";

const AT = "2026-01-01T00:00:00.000Z";

/** A library at schema 26, the last that kept entities as JSON. */
function openOldLibrary() {
  const db = new DatabaseSync(":memory:");
  const lib = {
    sql: {
      exec: (sql: string) =>
        sql.trimStart().startsWith("SELECT") ? db.prepare(sql).all() : (db.exec(sql), []),
    },
    ctx: {
      storage: {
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
    },
  } as unknown as LibraryDurableObject;
  migrate(lib, 26);
  const put = (type: string, id: string, value: object | null, deleted = 0) =>
    db
      .prepare(
        "INSERT INTO entities(entity_type, entity_id, payload, revision, deleted, updated_at) VALUES (?, ?, ?, 1, ?, 0)",
      )
      .run(
        type,
        id,
        value && JSON.stringify({ id, userId: "owner", createdAt: AT, description: "", ...value }),
        deleted,
      );
  const putFile = (id: string, deleted = 0) => {
    put("sourceFile", id, null, deleted);
    db.prepare("INSERT INTO media_blobs VALUES (?, 'audio/flac', 1, NULL, ?, 0, NULL)").run(id, AT);
    db.prepare(
      `INSERT INTO source_files(source_file_id, source_id, user_id, kind, filename, blob_object_key, created_at)
        VALUES (?, 'source', 'owner', 'audio', 'a.flac', ?, ?)`,
    ).run(id, id, AT);
  };
  put("source", "source", { kind: "upload" });
  put("artist", "artist", { name: "Artist" }, 1);
  put("album", "album", { title: "Album", credits: [{ artistId: "artist" }] }, 1);
  putFile("file", 1);
  put("track", "track", {
    title: "Track",
    albumId: "album",
    sourceFileId: "file",
    trackNumber: 1,
    durationMs: 1,
    credits: [{ artistId: "artist", role: "composer" }],
    tagIds: ["missing"],
  });
  return { db, lib, put, putFile };
}

const ids = (db: DatabaseSync, table: string) =>
  db
    .prepare(`SELECT id FROM ${table} ORDER BY id`)
    .all()
    .map(({ id }) => id);

it("restores required deleted parent records and drops dangling references during migration", () => {
  const { db, lib, put } = openOldLibrary();
  put("playlist", "playlist", {
    title: "Mix",
    entries: [
      { id: "one", trackId: "track" },
      { id: "two", trackId: "missing" },
      { id: "three", trackId: "track" },
    ],
  });
  put("attachment", "attachment", { name: "a.log", albumId: "missing", sourceFileId: "file" });
  put("user", "owner", { username: "owner" });
  migrate(lib);
  expect(["artists", "albums", "source_files", "tracks"].map((table) => ids(db, table))).toEqual([
    ["artist"],
    ["album"],
    ["file"],
    ["track"],
  ]);
  expect(ids(db, "attachments")).toEqual([]);
  expect(db.prepare("SELECT deleted FROM records WHERE id = 'attachment'").get()).toEqual({
    deleted: 1,
  });
  expect(db.prepare("SELECT id FROM playlist_entries ORDER BY position").all()).toEqual([
    { id: "one" },
    { id: "three" },
  ]);
  expect(db.prepare("SELECT * FROM track_tags").all()).toEqual([]);
  expect(db.prepare("SELECT owner_id FROM library_state").get()).toEqual({ owner_id: "owner" });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

it.each([
  [
    "holds entities of two accounts",
    ({ put }: ReturnType<typeof openOldLibrary>) =>
      put("tag", "tag", { name: "T", userId: "other" }),
  ],
  [
    "has a tag twice on one track",
    ({ put }: ReturnType<typeof openOldLibrary>) => {
      put("tag", "tag", { name: "T" });
      put("track", "tagged", {
        title: "Tagged",
        albumId: "album",
        sourceFileId: "file",
        trackNumber: 2,
        durationMs: 1,
        credits: [],
        tagIds: ["tag", "tag"],
      });
    },
  ],
  [
    "has an entity of a type that no table holds",
    ({ put }: ReturnType<typeof openOldLibrary>) => put("unknown", "unknown", {}),
  ],
  [
    "names a file it never had",
    ({ put }: ReturnType<typeof openOldLibrary>) =>
      put("track", "lost", {
        title: "Lost",
        albumId: "album",
        sourceFileId: "missing",
        trackNumber: 1,
        durationMs: 1,
        credits: [],
      }),
  ],
])("leaves a library that %s as it was", (_, spoil) => {
  const old = openOldLibrary();
  const { db, lib } = old;
  spoil(old);
  const before = db.prepare("SELECT * FROM entities ORDER BY entity_id").all();
  expect(() => {
    migrate(lib);
  }).toThrow(/constraint failed/u);
  expect(db.prepare("SELECT * FROM entities ORDER BY entity_id").all()).toEqual(before);
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
    version: 26,
  });
  expect(LATEST_VERSION).toBeGreaterThan(26);
  db.close();
});
