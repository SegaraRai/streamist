import { randomUUIDv7 } from "node:crypto";

import type { Entity } from "@streamist/core/library";
import {
  AlbumMergePreviewSchema,
  ArtistSplitPreviewSchema,
  LibraryCommandReceiptSchema,
  TrackBatchPreviewSchema,
} from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import { activeEntities } from "../src/library/entities.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { browserRequest } from "./http-fixtures.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));

vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

/** Two albums of artists of their own, with a track each, and tags. */
async function openAlbums() {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const apply = (command: unknown, baseRevision = library.revision()) =>
    LibraryCommandReceiptSchema.parse(
      data(
        library.execute(caller, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision,
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    );
  const create = (type: "artist" | "tag", name: string) => {
    const id = randomUUIDv7();
    expect(
      apply({
        type: `${type}.create`,
        [`${type}Id`]: id,
        name,
      }).outcome,
    ).toBe("applied");
    return id;
  };
  const [guest, main] = [create("artist", "Guest"), create("artist", "Main")];
  const [live, demo] = [create("tag", "Live"), create("tag", "Demo")];
  const album = (artistId: string, fields: object, patch: object) => {
    const albumId = randomUUIDv7();
    apply({
      type: "album.create",
      albumId,
      credits: [
        {
          artistId,
          role: "primary",
        },
      ],
      ...fields,
    });
    expect(apply({ type: "album.update", albumId, patch }).outcome).toBe("applied");
    const id = randomUUIDv7();
    createTrack(library, {
      userId,
      revision: library.revision(),
      track: {
        id,
        albumId,
        artistId,
      },
    });
    return {
      id: albumId,
      trackId: id,
    };
  };
  const year = (value: string) => ({
    value: `${value}-01-01`,
    precision: "year",
  });
  const source = album(
    guest,
    {
      title: "Source",
      releaseDate: year("1999"),
      discs: [
        {
          discNumber: 1,
          title: "Second",
        },
        {
          discNumber: 2,
          title: "Lost",
        },
      ],
    },
    {
      tagIds: [live],
      description: "About the source",
    },
  );
  const target = album(
    main,
    {
      title: "Target",
      releaseDate: year("2001"),
      discs: [
        {
          discNumber: 1,
          title: "First",
        },
      ],
    },
    {
      tagIds: [demo],
    },
  );
  const find = <T extends Entity["entityType"]>(type: T, id: string) =>
    activeEntities(library).find((entity) => entity.entityType === type && entity.id === id) as
      | Extract<Entity, { entityType: T }>
      | undefined;
  const changes = () => db.prepare("SELECT total_changes() AS n").get()!.n;
  return {
    db,
    library,
    caller,
    userId,
    apply,
    guest,
    main,
    live,
    demo,
    source,
    target,
    find,
    changes,
  };
}

it("previews an album merge accurately without writing to the database", async () => {
  const opened = await openAlbums();
  const { db, library, caller, apply, source, target, guest, live, demo, find, changes } = opened;
  try {
    const command = {
      type: "album.merge" as const,
      sourceAlbumId: source.id as never,
      targetAlbumId: target.id as never,
      // Remaps source disc 1 onto disc 2 alongside source disc 2.
      discNumbers: [{ from: 1, to: 2 }],
    };
    const written = changes();
    const preview = AlbumMergePreviewSchema.parse(data(library.previewAlbumMerge(caller, command)));
    expect(changes()).toBe(written);
    expect(preview).toMatchObject({
      revision: library.revision(),
      removedAlbum: { id: source.id, title: "Source", description: "About the source" },
      retainedAlbum: {
        id: target.id,
        trackCount: 1,
        before: {
          tagIds: [demo],
          description: "",
        },
        after: {
          tagIds: [demo, live],
          description: "About the source",
          discs: [
            { discNumber: 1, title: "First" },
            { discNumber: 2, title: "Second" },
          ],
        },
      },
      lostDiscs: [
        {
          discNumber: 2,
          title: "Lost",
        },
      ],
      tracks: [
        {
          id: source.trackId,
          previousDiscNumber: 1,
          discNumber: 2,
          previousReleaseDate: null,
          releaseDate: {
            value: "1999-01-01",
          },
        },
      ],
      images: [],
      // The track still credits the guest.
      deletedArtists: [],
    });

    expect(apply(command, preview.revision).outcome).toBe("applied");
    const { tagIds, releaseDate, description, discs } = find("album", target.id)!;
    expect({
      tagIds,
      releaseDate,
      description,
      discs,
    }).toEqual(preview.retainedAlbum.after);
    expect(find("track", source.trackId)).toMatchObject({
      albumId: target.id,
      discNumber: 2,
      releaseDate: preview.tracks[0]!.releaseDate,
    });
    expect(find("artist", guest)).toBeDefined();
  } finally {
    db.close();
  }
});

it("lists artists credited only by the merged album as deletedArtists", async () => {
  const { db, library, caller, apply, source, target, guest, main, find } = await openAlbums();
  try {
    apply({
      type: "track.update",
      trackId: source.trackId,
      patch: { credits: [{ artistId: main, role: "primary" }] },
    });
    const command = {
      type: "album.merge" as const,
      sourceAlbumId: source.id as never,
      targetAlbumId: target.id as never,
      discNumbers: [],
    };
    const preview = data(library.previewAlbumMerge(caller, command));
    expect(preview.deletedArtists).toEqual([{ id: guest, name: "Guest" }]);
    expect(find("artist", guest)).toBeDefined();
    expect(apply(command, preview.revision).outcome).toBe("applied");
    expect(find("artist", guest)).toBeUndefined();
  } finally {
    db.close();
  }
});

it("previews a track batch update accurately without writing to the database", async () => {
  const opened = await openAlbums();
  const { db, library, caller, apply, source, target, guest, main, live, find, changes } = opened;
  try {
    // Nothing but the track credits the guest.
    apply({
      type: "album.update",
      albumId: source.id,
      patch: { credits: [{ artistId: main, role: "primary" }] },
    });
    const update = (patch: object) => ({
      type: "track.batchUpdate" as const,
      trackIds: [source.trackId, target.trackId] as never[],
      patch: patch as never,
    });
    const tagged = data(
      library.previewTrackBatch(
        caller,
        update({
          addTagIds: [live],
        }),
      ),
    );
    expect(tagged.tracks.map(({ before, after }) => ({ before, after }))).toEqual([
      {
        before: { tagIds: [] },
        after: { tagIds: [live] },
      },
      {
        before: { tagIds: [] },
        after: { tagIds: [live] },
      },
    ]);

    const command = update({
      credits: [
        {
          artistId: main,
          role: "primary",
        },
      ],
      genre: null,
    });
    const written = changes();
    const preview = TrackBatchPreviewSchema.parse(data(library.previewTrackBatch(caller, command)));
    expect(changes()).toBe(written);
    // The target's track has these credits and no genre already.
    expect(preview.tracks).toMatchObject([
      {
        id: source.trackId,
        before: {
          credits: [{ artistId: guest }],
        },
        after: {
          credits: [{ artistId: main }],
        },
      },
      {
        id: target.trackId,
        before: {},
        after: {},
      },
    ]);
    expect(preview.tracks[1]!.after).toEqual({});
    expect(preview.tracks[0]!.after).not.toHaveProperty("genre");
    expect(preview.deletedArtists).toEqual([{ id: guest, name: "Guest" }]);

    expect(apply(command, preview.revision).outcome).toBe("applied");
    expect(find("track", source.trackId)!.credits).toEqual(preview.tracks[0]!.after.credits);
    expect(find("artist", guest)).toBeUndefined();
    // The library has changed since the preview.
    expect(apply(command, preview.revision).outcome).toBe("conflict");
  } finally {
    db.close();
  }
});

it("splits an artist as previewed, then deletes it and redirects to the first part", async () => {
  const opened = await openAlbums();
  const { db, library, caller, apply, guest, main, source, find } = opened;
  try {
    apply({
      type: "artist.update",
      artistId: guest,
      patch: { name: "Main (CV. Voice)", aliases: ["Main (Voice)"] },
    });
    apply({
      type: "track.update",
      trackId: source.trackId,
      patch: { credits: [{ artistId: guest, creditedAs: "Main (Voice)" }] },
    });
    const split = {
      sourceArtistId: guest,
      creditedAs: [null, "Main (Voice)"],
      parts: [
        { artistId: main, creditedAs: "Main (CV. Voice)" },
        { artistId: randomUUIDv7(), createName: "Voice", role: "vocalist", roleLabel: "CV" },
      ],
    };
    const before = library.revision();
    const answer = await browserRequest(opened, "POST", "/manage/library/artist-split-preview", {
      body: JSON.stringify(split),
    });
    expect(answer.status).toBe(200);
    const preview = ArtistSplitPreviewSchema.parse((answer.body as { data: unknown }).data);
    expect(library.revision()).toBe(before);
    expect(preview.sourceArtist).toMatchObject({ id: guest, deleted: true, aliases: [] });

    expect(apply({ type: "artist.split", ...split }, preview.revision).outcome).toBe("applied");
    expect(find("track", source.trackId)!.credits).toEqual(preview.tracks[0]!.after.credits);
    expect(find("album", source.id)!.credits).toEqual(preview.albums[0]!.after.credits);
    expect(find("artist", guest)).toBeUndefined();
    expect(find("artist", main)!.aliases).toEqual(["Main (CV. Voice)", "Main (Voice)"]);
    expect(data(library.entityRedirect(caller, "artist", guest))).toEqual({ targetId: main });
  } finally {
    db.close();
  }
});

it("keeps a split artist that the trash or an unsplit credit still needs", async () => {
  const { db, library, caller, apply, guest, main, source, find } = await openAlbums();
  try {
    const split = {
      type: "artist.split",
      sourceArtistId: guest,
      parts: [{ artistId: main }, { artistId: randomUUIDv7(), createName: "New" }],
    };
    expect(apply({ type: "track.delete", trackId: source.trackId }).outcome).toBe("applied");
    expect(apply(split).outcome).toBe("applied");
    expect(find("artist", guest)).toBeDefined();
    expect(data(library.entityRedirect(caller, "artist", guest))).toEqual({ targetId: null });
  } finally {
    db.close();
  }
});

it("answers previews over HTTP to the owner's view only, with the reason of a refusal", async () => {
  const opened = await openAlbums();
  const { db, library, caller, source, target, live } = opened;
  try {
    const merge = (targetAlbumId: string, options: { profile?: string } = {}) =>
      browserRequest(opened, "POST", "/manage/library/album-merge-preview", {
        ...options,
        body: JSON.stringify({ sourceAlbumId: source.id, targetAlbumId }),
      });
    const batch = (
      trackIds: string[],
      patch: object = {
        addTagIds: [live],
      },
    ) =>
      browserRequest(opened, "POST", "/manage/library/track-batch-preview", {
        body: JSON.stringify({
          trackIds,
          patch,
        }),
      });
    expect(await merge(target.id)).toMatchObject({
      status: 200,
      body: {
        ok: true,
        data: {
          removedAlbum: {
            id: source.id,
          },
        },
      },
    });
    expect(await batch([source.trackId])).toMatchObject({
      status: 200,
      body: {
        ok: true,
        data: {
          tracks: [
            {
              id: source.trackId,
            },
          ],
        },
      },
    });
    expect(await batch([randomUUIDv7()])).toMatchObject({
      status: 422,
      body: {
        error: {
          message: "track_not_found",
          code: "track_not_found",
        },
      },
    });
    expect((await batch([source.trackId], {})).status).toBe(400);
    expect((await batch([])).status).toBe(400);
    expect((await merge(source.id)).status).toBe(400);

    const { id: profile } = data(
      library.createProfile(caller, {
        name: "Managed",
        defaultVisibility: "hidden",
      }),
    );
    expect((await merge(target.id, { profile })).status).toBe(403);
  } finally {
    db.close();
  }
});
