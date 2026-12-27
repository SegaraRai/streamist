import { randomUUIDv7 } from "node:crypto";

import { EntitySchema } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import { entitiesByKeys } from "../src/library/entities.ts";
import { entityWriter } from "../src/library/entity-writes.ts";
import { openLibrary, storeAudioFile } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("assigns sequential revisions and sync events, queueing R2 deletions only when a reason is given", async () => {
  const { db, library } = await openLibrary();
  const now = new Date().toISOString();
  const userId = randomUUIDv7();
  const [kept, deleted] = ["Kept", "Deleted"].map((name) =>
    EntitySchema.parse({
      entityType: "artist",
      id: randomUUIDv7(),
      userId,
      name,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const start = library.revision();
  const mutationId = randomUUIDv7();
  const remove = (objectKey: string) => ({
    type: "delete" as const,
    entityType: "artist" as const,
    entityId: deleted!.id,
    objectKey,
  });
  library.ctx.storage.transactionSync(() => {
    const writer = entityWriter(library, mutationId);
    writer.write({ type: "put", entity: kept! });
    writer.write({ type: "put", entity: deleted! });
    writer.write(remove("stays"));
    writer.write(remove("goes"), "test");
    expect(writer.finish()).toBe(start + 4);
  });

  expect(library.revision()).toBe(start + 4);
  const keys = [kept!, deleted!].map(({ id }) => ({ entityType: "artist" as const, entityId: id }));
  expect(entitiesByKeys(library, keys)).toMatchObject([{ name: "Kept", revision: start + 1 }]);
  expect(
    db
      .prepare(
        `SELECT revision, mutation_id AS mutationId, json_extract(operation, '$.type') AS type
          FROM sync_events ORDER BY revision`,
      )
      .all(),
  ).toEqual(
    ["put", "put", "delete", "delete"].map((type, index) => ({
      revision: start + index + 1,
      mutationId,
      type,
    })),
  );
  expect(db.prepare("SELECT object_key AS key, reason FROM deletion_outbox").all()).toEqual([
    { key: "goes", reason: "test" },
  ]);
  db.close();
});

it("restricts a library to a single account and blocks deleting referenced entities", async () => {
  const { db, library } = await openLibrary();
  const record = {
    revision: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const write = (value: object) =>
    library.ctx.storage.transactionSync(() => {
      const writer = entityWriter(library);
      writer.write({ type: "put", entity: EntitySchema.parse(value) });
      writer.finish();
    });
  const userId = randomUUIDv7();
  const artist = { entityType: "artist", id: randomUUIDv7(), name: "Artist", userId, ...record };
  write(artist);
  expect(() => write({ ...artist, id: randomUUIDv7(), userId: randomUUIDv7() })).toThrow(
    "belongs to another account",
  );
  write({
    entityType: "album",
    id: randomUUIDv7(),
    title: "Album",
    credits: [{ artistId: artist.id }],
    userId,
    ...record,
  });
  const revision = library.revision();
  expect(() =>
    library.ctx.storage.transactionSync(() => {
      const writer = entityWriter(library);
      writer.write({
        type: "delete",
        entityType: "artist",
        entityId: artist.id,
        objectKey: null,
      });
      writer.finish();
    }),
  ).toThrow("FOREIGN KEY");
  expect(library.revision()).toBe(revision);
  db.close();
});

it("rejects rows that violate entity-table integrity triggers and constraints", async () => {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const file = storeAudioFile(library, { userId, revision: 0 });
  db.exec(`
    INSERT INTO records(id, type, revision, updated_at)
      VALUES ('artist', 'artist', 1, 1), ('album', 'album', 1, 1), ('image', 'image', 1, 1),
        ('variant', 'imageVariant', 1, 1), ('tag', 'tag', 1, 1);
    INSERT INTO artists(id, name, description, created_at) VALUES ('artist', '', '', '');
    INSERT INTO albums(id, title, description, created_at) VALUES ('album', '', '', '');
    INSERT INTO tags(id, name, created_at) VALUES ('tag', '', '');
  `);
  const image =
    (owners: string, role: string | null = null) =>
    () =>
      db
        .prepare(
          `INSERT INTO images(id, album_id, artist_id, source_file_id, name, role, width, height,
            palette_json, created_at)
          VALUES ('image', ${owners}, ?, '', ?, 1, 1, '{}', '')`,
        )
        .run(file, role);
  expect(image("NULL, NULL")).toThrow("one owner");
  expect(image("'album', 'artist'")).toThrow("one owner");
  expect(image("'album', NULL", "heroBackground")).toThrow("only an artist");
  image("NULL, 'artist'", "heroBackground")();
  expect(() => {
    db.exec("UPDATE images SET artist_id = NULL");
  }).toThrow("one owner");

  const artist = "INSERT INTO artists(id, name, description, created_at) VALUES";
  expect(() => {
    db.exec(`${artist} ('nobody', '', '', '')`);
  }).toThrow("no record");
  expect(() => {
    db.exec(`${artist} ('album', '', '', '')`);
  }).toThrow("no record");
  for (const twice of [
    "INSERT INTO album_tags VALUES ('album', 0, 'tag'), ('album', 1, 'tag')",
    "INSERT INTO album_discs(album_id, position, disc_number) VALUES ('album', 0, 1), ('album', 1, 1)",
  ]) {
    expect(() => {
      db.exec(twice);
    }).toThrow("UNIQUE");
  }

  // A variant that goes with its image is recorded as deleted too.
  db.exec(`
    INSERT INTO image_variants
      VALUES ('variant', 'image', '', '', 'key', '', 1, '', 1, 1, 1, '');
    DELETE FROM images;
  `);
  expect(db.prepare("SELECT id FROM records WHERE deleted = 1 ORDER BY id").all()).toEqual([
    { id: "image" },
    { id: "variant" },
  ]);
  db.close();
});
