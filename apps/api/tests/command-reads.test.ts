import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";

import { entityKey, type Entity } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import {
  LibraryCommandPlanError,
  planLibraryCommand,
  type LibraryCommand,
} from "@streamist/core/management";
import { UserIdSchema } from "@streamist/core/primitives";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { entitiesForCommand } from "../src/library/commands.ts";
import { activeEntities, entitiesByTypes, type TypedEntity } from "../src/library/entities.ts";
import { openLibrary } from "./library-fixtures.ts";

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

const limits = { ...LIMITS };

afterEach(() => {
  Object.assign(LIMITS, limits);
});

/** A small library with every kind of entity. */
async function openFixture() {
  const { db, library } = await openLibrary();
  const backup = new Uint8Array(
    readFileSync(new URL("fixtures/library-34.json.gz", import.meta.url)),
  );
  Object.assign(library.env, {
    BACKUPS: { get: async () => ({ body: new Blob([backup]).stream() }) },
  });
  expect(await library.loadBackup("backup")).toMatchObject({ ok: true });
  // Two albums with an attachment each, so that moving one adds to those of another.
  const [attachment] = entitiesByTypes(library, ["attachment"]) as TypedEntity<"attachment">[];
  const other = entitiesByTypes(library, ["album"]).find(({ id }) => id !== attachment!.albumId);
  const { userId } = attachment!;
  expect(
    library.execute(
      { userId, ownerName: "Owner", profileId: null, mediaOrigin: null },
      {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "attachment.move", attachmentId: attachment!.id, albumId: other!.id },
      },
    ),
  ).toMatchObject({ ok: true, data: { outcome: "applied" } });
  const entities = activeEntities(library);
  const idsOf = (type: Entity["entityType"]) =>
    entities.filter(({ entityType }) => entityType === type).map(({ id }) => id);
  return { db, library, userId, entities, idsOf };
}

type Fixture = Awaited<ReturnType<typeof openFixture>>;

/** Generates all commands that read related entities beyond the IDs named in the command. */
function commandsOf({ entities, idsOf }: Fixture): LibraryCommand[] {
  const missing = randomUUIDv7();
  const created = randomUUIDv7();
  const withMissing = (type: Entity["entityType"]) => [...idsOf(type), missing];
  const [albums, artists, playlists, images, tags] = (
    ["album", "artist", "playlist", "image", "tag"] as const
  ).map(withMissing) as [string[], string[], string[], string[], string[]];
  const pairs = (ids: string[]) =>
    ids.flatMap((source) => ids.filter((id) => id !== source).map((target) => [source, target]));
  const owners = [
    ...albums.map((id) => ({ type: "album", id })),
    ...artists.map((id) => ({ type: "artist", id })),
    ...playlists.map((id) => ({ type: "playlist", id })),
  ];
  const roles = ["artwork", "heroBackground"];
  const names = entities.flatMap((entity) =>
    entity.entityType === "tag" ? [entity.name.toUpperCase(), `${entity.name} 2`] : [],
  );
  return [
    ...albums.map((albumId) => ({ type: "album.delete", albumId })),
    ...albums.flatMap((albumId) =>
      tags.map((tagId) => ({ type: "album.tags.moveToTracks", albumId, tagIds: [tagId] })),
    ),
    ...pairs(albums).map(([sourceAlbumId, targetAlbumId]) => ({
      type: "album.merge",
      sourceAlbumId,
      targetAlbumId,
      discNumbers: [{ from: 1, to: 2 }],
    })),
    ...artists.map((artistId) => ({ type: "artist.delete", artistId })),
    ...pairs(artists).map(([sourceArtistId, targetArtistId]) => ({
      type: "artist.merge",
      sourceArtistId,
      targetArtistId,
    })),
    ...pairs(artists).map(([sourceArtistId, artistId]) => ({
      type: "artist.split",
      sourceArtistId,
      creditedAs: [null],
      parts: [{ artistId }, { artistId: created, createName: "Created" }],
    })),
    ...playlists.map((playlistId) => ({ type: "playlist.delete", playlistId })),
    ...withMissing("track").map((trackId) => ({ type: "track.delete", trackId })),
    ...images.flatMap((imageId) => [
      { type: "image.delete", imageId },
      ...[...roles, null].map((role) => ({ type: "image.update", imageId, patch: { role } })),
      ...owners.flatMap((owner) => [
        { type: "image.move", imageId, owner },
        ...[...roles, null].map((role) => ({ type: "image.move", imageId, owner, role })),
        ...roles.map((role) => ({ type: "image.role.replace", owner, role, imageId })),
      ]),
    ]),
    ...owners.flatMap((owner) => [
      { type: "artwork.clear", owner },
      ...roles.map((role) => ({ type: "image.role.replace", owner, role, imageId: null })),
    ]),
    ...withMissing("attachment").flatMap((attachmentId) =>
      albums.map((albumId) => ({ type: "attachment.move", attachmentId, albumId })),
    ),
    ...names.map((name) => ({ type: "tag.create", tagId: missing, name })),
    ...tags.flatMap((tagId) => [
      { type: "tag.delete", tagId },
      ...names.map((name) => ({ type: "tag.update", tagId, patch: { name } })),
    ]),
  ] as LibraryCommand[];
}

/** Plans `command` against `entities`, returning the resulting write map or the rejection error code. */
function planOf(entities: readonly Entity[], command: LibraryCommand, userId: string) {
  try {
    const { writes } = planLibraryCommand(
      entities,
      command,
      UserIdSchema.parse(userId),
      "2026-01-01T00:00:00.000Z",
    );
    return new Map(
      writes.map((write) => [
        write.type === "put"
          ? entityKey(write.entity.entityType, write.entity.id)
          : entityKey(write.entityType, write.entityId),
        write,
      ]),
    );
  } catch (error) {
    if (error instanceof LibraryCommandPlanError) {
      return error.code;
    }
    throw error;
  }
}

it.each([
  ["", {}],
  // Enforce tight ceilings so any growth fails, verifying that entitiesForCommand reads limit counters.
  [" under limit ceilings", { albumImages: 1, otherImages: 1, albumAttachments: 1, tags: 1 }],
])(
  "plans every command identically from entitiesForCommand and from the full library%s",
  async (_, ceilings) => {
    const fixture = await openFixture();
    const { db, library, userId, entities } = fixture;
    Object.assign(LIMITS, ceilings);
    const outcomes = new Set<string>();
    for (const command of commandsOf(fixture)) {
      const plan = planOf(entitiesForCommand(library, command), command, userId);
      expect(plan, JSON.stringify(command)).toEqual(planOf(entities, command, userId));
      outcomes.add(typeof plan === "string" ? plan : command.type);
    }
    expect([...outcomes]).toEqual(
      expect.arrayContaining([
        "album.delete",
        "artist.merge",
        "artist.split",
        "tag.delete",
        "artist_referenced",
        "image_role_conflict",
        "tag_name_conflict",
        ...("tags" in ceilings ? ["limit_exceeded"] : ["album.merge", "attachment.move"]),
      ]),
    );
    db.close();
  },
);

it("reads only deleted or modified rows during a delete command", async () => {
  const fixture = await openFixture();
  const { db, library, userId, entities } = fixture;
  for (const command of commandsOf(fixture)) {
    const plan = /^(?:album|track|playlist|image|tag)\.delete$/u.test(command.type)
      ? planOf(entities, command, userId)
      : "";
    if (typeof plan !== "string") {
      expect(
        entitiesForCommand(library, command)
          .map(({ entityType, id }) => entityKey(entityType, id))
          .toSorted(),
      ).toEqual([...plan.keys()].toSorted());
    }
  }
  db.close();
});
