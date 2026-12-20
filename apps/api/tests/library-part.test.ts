import { randomUUIDv7 } from "node:crypto";

import {
  LibrarySnapshotResponseSchema,
  PART_LIST_LENGTH,
  type LibraryView,
  type PublicLibraryEntity,
} from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

/** A library of `count` albums with two tracks each, a playlist and a tag. */
async function libraryOf(count: number) {
  const { db, library: lib } = await openLibrary();
  Object.assign(lib, { env: { LIBRARY_CACHE: { get: async () => null, put: async () => {} } } });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const record = {
    userId,
    revision: 0,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
  const artists = Array.from({ length: 70 }, (_, index) => ({
    entityType: "artist",
    id: randomUUIDv7(),
    name: `Artist ${String(index)}`,
    ...record,
  }));
  const tag = { entityType: "tag", id: randomUUIDv7(), name: "Live", ...record };
  const albums = Array.from({ length: count }, (_, index) => ({
    entityType: "album",
    id: randomUUIDv7(),
    title: `Album ${String(index)}`,
    credits: [{ artistId: artists[index % artists.length]!.id, role: "primary" }],
    tagIds: index === 0 ? [tag.id] : [],
    ...record,
    createdAt: new Date(Date.UTC(2024, 0, 1 + index)).toISOString(),
  }));
  data(
    await lib.importLibraryBatch({
      batchId: "library",
      userId,
      batch: { entities: [...artists, tag, ...albums] },
    }),
  );
  const tracks: { id: string; albumId: string }[] = [];
  for (const { id: albumId, credits } of albums) {
    for (let index = 0; index < 2; index++) {
      const track = { id: randomUUIDv7(), albumId, artistId: credits[0]!.artistId };
      createTrack(lib, { userId, revision: lib.revision(), track });
      tracks.push(track);
    }
  }
  const playlistId = randomUUIDv7();
  data(
    lib.execute(caller, {
      commandId: randomUUIDv7(),
      userId,
      baseRevision: lib.revision(),
      createdAt: record.createdAt,
      command: {
        type: "playlist.create",
        playlistId,
        title: "Playlist",
        trackIds: [tracks[5]!.id, tracks[0]!.id],
      },
    }),
  );
  const read = async (view?: LibraryView, profileId: string | null = null, recent?: string[]) => {
    const response = await lib.snapshot(
      {
        ...caller,
        profileId,
      },
      view,
      recent,
    );
    const parsed = LibrarySnapshotResponseSchema.parse(await response.json());
    if (!parsed.ok) {
      throw new Error("The snapshot was refused");
    }
    return parsed.data;
  };
  return { db, lib, caller, artists, albums, tag, tracks, playlistId, read };
}

const ids = (entities: readonly PublicLibraryEntity[], type: PublicLibraryEntity["entityType"]) =>
  entities.filter(({ entityType }) => entityType === type).map(({ id }) => id as string);

it("answers a page of a large library with what it shows, as the whole library has it", async () => {
  const { db, albums, artists, tag, tracks, playlistId, read } = await libraryOf(100);
  try {
    const whole = await read();
    expect(whole.part).toBeUndefined();
    const wholeById = new Map(whole.entities.map((entity) => [entity.id as string, entity]));
    const counts = { album: 100, artist: 70, playlist: 1, track: 200 };

    const listed = await read("albums");
    expect(listed.part).toMatchObject({ view: "albums", counts });
    const newest = albums.toReversed().slice(0, PART_LIST_LENGTH);
    expect(new Set(ids(listed.entities, "album"))).toEqual(new Set(newest.map(({ id }) => id)));
    expect(listed.part?.trackCounts[newest[0]!.id]).toBe(2);
    expect(ids(listed.entities, "track")).toEqual([]);

    const album = await read(`collection:${albums[0]!.id}`);
    expect(ids(album.entities, "album")).toEqual([albums[0]!.id]);
    expect(new Set(ids(album.entities, "track"))).toEqual(
      new Set(tracks.slice(0, 2).map(({ id }) => id)),
    );
    expect(ids(album.entities, "artist")).toEqual([artists[0]!.id]);
    expect(ids(album.entities, "tag")).toEqual([tag.id]);

    const playlist = await read(`collection:${playlistId}`);
    expect(new Set(ids(playlist.entities, "track"))).toEqual(
      new Set([tracks[5]!.id, tracks[0]!.id]),
    );
    const artist = await read(`collection:${artists[3]!.id}`);
    expect(artist.part?.trackCounts[artists[3]!.id]).toBe(4);
    expect(artist.part?.trackCounts[albums[3]!.id]).toBe(2);

    const resume = await read("home", null, ["missing", tracks[133]!.id]);
    expect(ids(resume.entities, "track")).toContain(tracks[133]!.id);
    const home = await read("home");
    expect(ids(home.entities, "track")).toHaveLength(5);
    expect(ids(resume.entities, "track")).toEqual(
      expect.arrayContaining(ids(home.entities, "track")),
    );
    expect(ids(home.entities, "album")).toContain(albums.at(-1)!.id);
    expect((await read("none")).entities).toEqual([]);
    expect((await read("collection:missing")).entities).toEqual([]);

    for (const { entities } of [listed, album, playlist, artist, home, await read("tracks")]) {
      for (const entity of entities) {
        expect(entity).toEqual(wholeById.get(entity.id));
      }
    }
  } finally {
    db.close();
  }
});

it("leaves out of a part what the profile hides", async () => {
  const { db, lib, caller, albums, read } = await libraryOf(100);
  try {
    const hidden = albums.at(-1)!.id;
    const profile = data(
      lib.createProfile(caller, { name: "Kids", defaultVisibility: "visible" }),
    ) as { id: string };
    data(
      lib.changeProfile(profile.id, {
        type: "replaceRules",
        body: { rules: [{ subjectType: "album", subjectId: hidden, effect: "exclude" }] },
      }),
    );
    const listed = await read("albums", profile.id);
    expect(listed.part?.counts).toMatchObject({ album: 99, track: 198 });
    expect(ids(listed.entities, "album")).not.toContain(hidden);
    expect((await read(`collection:${hidden}`, profile.id)).entities).toEqual([]);
  } finally {
    db.close();
  }
});

it("answers a small library whole, whatever the page shows", async () => {
  const { db, read } = await libraryOf(3);
  try {
    const answer = await read("albums");
    expect(answer.part).toBeUndefined();
    expect(ids(answer.entities, "track")).toHaveLength(6);
  } finally {
    db.close();
  }
});
