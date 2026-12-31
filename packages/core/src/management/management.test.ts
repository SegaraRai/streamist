import { describe, expect, it } from "vite-plus/test";

import { EntitySchema, type Entity } from "../library/entities.ts";
import { LIMIT_EXCEEDED, LIMITS } from "../limits.ts";
import { UserIdSchema } from "../primitives.ts";
import { planLibraryCommand, previewArtistMerge } from "./management-plan.ts";
import {
  ArtistMergePreviewSchema,
  LibraryCommandSchema,
  LibraryCommandEnvelopeSchema,
} from "./management.ts";
import { LibraryCommandPlanError } from "./plan/draft.ts";
import { libraryCommandReadScope } from "./plan/read-scope.ts";

const id = (suffix: string) => `0198f4ec-7bb9-7000-8000-${suffix.padStart(12, "0")}`;
const userId = UserIdSchema.parse(id("1"));
const timestamp = "2026-07-31T00:00:00.000Z";
const metadata = {
  userId,
  revision: 0,
  createdAt: timestamp,
  updatedAt: timestamp,
};

function entity(value: unknown): Entity {
  return EntitySchema.parse(value);
}

const artistA = entity({
  entityType: "artist",
  id: id("10"),
  name: "Artist A",
  sortName: null,
  description: "",
  ...metadata,
}) as Extract<Entity, { entityType: "artist" }>;
const artistB = entity({
  entityType: "artist",
  id: id("11"),
  name: "Artist B",
  sortName: null,
  description: "",
  ...metadata,
}) as Extract<Entity, { entityType: "artist" }>;
const album = entity({
  entityType: "album",
  id: id("20"),
  title: "Album",
  sortTitle: null,
  description: "",
  credits: [{ artistId: artistA.id, role: "primary" }],
  ...metadata,
}) as Extract<Entity, { entityType: "album" }>;
const sourceFileId = id("30");
const variant = entity({
  entityType: "audioVariant",
  id: id("40"),
  trackId: id("50"),
  purpose: "stream",
  format: "opus",
  mediaType: "audio/webm; codecs=opus",
  objectKey: `users/${userId}/tracks/file.weba`,
  byteSize: 100,
  sha256: "a".repeat(64),
  crc32: 0,
  durationMs: 1_000,
  ...metadata,
}) as Extract<Entity, { entityType: "audioVariant" }>;
const track = entity({
  entityType: "track",
  id: id("50"),
  title: "Track",
  sortTitle: null,
  albumId: album.id,
  credits: [
    { artistId: artistA.id, role: "primary" },
    { artistId: artistB.id, role: "featured" },
  ],
  sourceFileId,
  discNumber: 1,
  trackNumber: 1,
  durationMs: 1_000,
  comment: null,
  lyrics: null,
  releaseDate: null,
  genre: null,
  bpm: null,
  ...metadata,
}) as Extract<Entity, { entityType: "track" }>;
const playlist = entity({
  entityType: "playlist",
  id: id("60"),
  title: "Playlist",
  description: "",
  entries: [{ id: id("61"), trackId: track.id }],
  ...metadata,
}) as Extract<Entity, { entityType: "playlist" }>;

function libraryImage(
  imageId: string,
  owner: { type: "album" | "artist" | "playlist"; id: string },
  role: "artwork" | "heroBackground" | null,
): Extract<Entity, { entityType: "image" }> {
  return entity({
    entityType: "image",
    id: imageId,
    name: "Library image",
    owner,
    role,
    sourceFileId,
    width: 100,
    height: 100,
    palette: {
      algorithm: "oklab-kmeans-v1",
      dominant: "#112233",
      accent: "#84ccaf",
      swatches: [
        {
          hex: "#84ccaf",
          population: 1,
          x: 0.5,
          y: 0.5,
          lightness: 0.8,
          chroma: 0.12,
          hue: 165,
        },
      ],
    },
    ...metadata,
  }) as Extract<Entity, { entityType: "image" }>;
}

describe("library management contracts", () => {
  it("reads only one playlist for a simple playlist update", () => {
    expect(
      libraryCommandReadScope({
        type: "playlist.update",
        playlistId: playlist.id,
        patch: { title: "Renamed" },
      }),
    ).toEqual({
      keys: [{ entityType: "playlist", entityId: playlist.id }],
      related: [],
      scanTypes: [],
    });
  });

  it("rejects an empty update patch", () => {
    expect(
      LibraryCommandEnvelopeSchema.safeParse({
        commandId: id("100"),
        userId,
        baseRevision: 0,
        createdAt: timestamp,
        command: { type: "track.update", trackId: track.id, patch: {} },
      }).success,
    ).toBe(false);
  });

  it("sets and clears an album's title language, and refuses what is not a language tag", () => {
    const set = planLibraryCommand(
      [artistA, album],
      LibraryCommandSchema.parse({
        type: "album.update",
        albumId: album.id,
        patch: { titleLanguage: "zh-Hant" },
      }),
      userId,
      timestamp,
    );
    expect(set.writes[0]).toMatchObject({ entity: { titleLanguage: "zh-Hant" } });
    const cleared = planLibraryCommand(
      [artistA, { ...album, titleLanguage: "ja" }],
      LibraryCommandSchema.parse({
        type: "album.update",
        albumId: album.id,
        patch: { titleLanguage: null },
      }),
      userId,
      timestamp,
    );
    expect(cleared.writes[0]).toMatchObject({ entity: { titleLanguage: null } });
    for (const language of ["Japanese", "ja_JP", "", "j"]) {
      expect(
        LibraryCommandSchema.safeParse({
          type: "track.update",
          trackId: track.id,
          patch: { titleLanguage: language },
        }).success,
      ).toBe(false);
    }
  });

  it("adds a track again as a new playlist entry", () => {
    const plan = planLibraryCommand(
      [artistA, artistB, album, track, playlist],
      { type: "playlist.tracks.add", playlistId: playlist.id, trackIds: [track.id, track.id] },
      userId,
      timestamp,
      (() => {
        let next = 70;
        return () => id(String(next++));
      })(),
    );
    expect(plan.writes).toHaveLength(1);
    expect(plan.writes[0]).toMatchObject({
      type: "put",
      entity: {
        entityType: "playlist",
        entries: [
          { id: id("61"), trackId: track.id },
          { id: id("70"), trackId: track.id },
          { id: id("71"), trackId: track.id },
        ],
      },
    });
  });

  it("removes one entry and keeps the other appearances of its track", () => {
    const repeated = {
      ...playlist,
      entries: [...playlist.entries, { id: id("62"), trackId: track.id }],
    };
    const plan = planLibraryCommand(
      [repeated as typeof playlist],
      LibraryCommandSchema.parse({
        type: "playlist.entries.remove",
        playlistId: playlist.id,
        entryIds: [id("61")],
      }),
      userId,
      timestamp,
    );
    expect(plan.writes[0]).toMatchObject({
      entity: { entries: [{ id: id("62"), trackId: track.id }] },
    });
  });

  it("plans playlist reorders as native constant-write operations", () => {
    const second = { id: id("62"), trackId: track.id };
    const plan = planLibraryCommand(
      [{ ...playlist, entries: [...playlist.entries, second] } as typeof playlist],
      LibraryCommandSchema.parse({
        type: "playlist.entries.reorder",
        playlistId: playlist.id,
        entryId: second.id,
        beforeId: id("61"),
      }),
      userId,
      timestamp,
    );
    expect(plan.writes).toEqual([
      {
        type: "reorder",
        entityType: "playlist",
        entityId: playlist.id,
        field: "entries",
        itemId: second.id,
        beforeId: id("61"),
      },
    ]);
  });

  it("rejects entities owned by another library", () => {
    const otherUserId = UserIdSchema.parse(id("2"));
    expect(() =>
      planLibraryCommand(
        [{ ...playlist, userId: otherUserId }],
        { type: "playlist.update", playlistId: playlist.id, patch: { title: "Nope" } },
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError("owner_mismatch"));
  });

  it("removes a deleted track from playlists and schedules its variants for deletion", () => {
    const plan = planLibraryCommand(
      [artistA, artistB, album, track, variant, playlist],
      { type: "track.delete", trackId: track.id },
      userId,
      timestamp,
    );
    expect(plan.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({ entityType: "playlist", entries: [] }),
        }),
        expect.objectContaining({
          type: "delete",
          entityType: "audioVariant",
          entityId: variant.id,
          objectKey: variant.objectKey,
        }),
        expect.objectContaining({
          type: "delete",
          entityType: "track",
          entityId: track.id,
        }),
      ]),
    );
  });

  it("rewrites primary and credited artist references during merge", () => {
    const sourceImageId = id("70");
    const targetImageId = id("71");
    const source = artistA;
    const target = artistB;
    const sourceImage = entity({
      entityType: "image",
      id: sourceImageId,
      name: "Source artwork",
      owner: { type: "artist", id: source.id },
      role: "artwork",
      sourceFileId,
      width: 100,
      height: 100,
      palette: {
        algorithm: "oklab-kmeans-v1",
        dominant: "#112233",
        accent: "#84ccaf",
        swatches: [
          { hex: "#84ccaf", population: 1, x: 0.5, y: 0.5, lightness: 0.8, chroma: 0.12, hue: 165 },
        ],
      },
      ...metadata,
    });
    const targetImage = entity({
      ...sourceImage,
      id: targetImageId,
      name: "Target artwork",
      owner: { type: "artist", id: target.id },
    });
    const unrelated = entity({
      ...album,
      id: id("21"),
      credits: [{ artistId: artistB.id, role: "primary" }],
    });
    const inputs = [source, target, sourceImage, targetImage, album, unrelated, track];
    const preview = previewArtistMerge(
      inputs,
      { type: "artist.merge", sourceArtistId: artistA.id, targetArtistId: artistB.id },
      userId,
      timestamp,
    );
    expect(ArtistMergePreviewSchema.parse({ revision: 1, ...preview })).toMatchObject({
      removedArtist: { id: source.id },
      retainedArtist: { id: target.id },
      albums: [{ id: album.id }],
      tracks: [
        {
          id: track.id,
          before: { credits: [{ artistId: source.id }, { artistId: artistB.id }] },
          after: { credits: [{ artistId: target.id }, { artistId: artistB.id }] },
        },
      ],
      images: [{ id: sourceImageId, previousRole: "artwork", role: null }],
    });
    const noCreditText = { creditedAs: null, leadingJoin: null, roleLabel: null };
    const plan = planLibraryCommand(
      [source, target, sourceImage, targetImage, album, unrelated, track],
      { type: "artist.merge", sourceArtistId: artistA.id, targetArtistId: artistB.id },
      userId,
      timestamp,
    );
    expect(plan.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "image",
            id: sourceImageId,
            owner: { type: "artist", id: artistB.id },
            role: null,
          }),
        }),
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "album",
            credits: [
              {
                artistId: artistB.id,
                role: "primary",
                ...noCreditText,
                creditedAs: source.name,
              },
            ],
          }),
        }),
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "track",
            credits: [
              { artistId: artistB.id, role: "primary", ...noCreditText, creditedAs: source.name },
              { artistId: artistB.id, role: "featured", ...noCreditText },
            ],
          }),
        }),
        expect.objectContaining({
          type: "delete",
          entityType: "artist",
          entityId: artistA.id,
        }),
      ]),
    );

    const dropCreditedAs = planLibraryCommand(
      [
        source,
        target,
        entity({
          ...album,
          credits: [{ artistId: source.id, role: "primary" }],
        }),
        entity({
          ...track,
          credits: [{ artistId: source.id, role: "primary", creditedAs: "Custom Name" }],
        }),
      ],
      {
        type: "artist.merge",
        sourceArtistId: artistA.id,
        targetArtistId: artistB.id,
        preserveCreditedAs: false,
      },
      userId,
      timestamp,
    );
    expect(dropCreditedAs.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "album",
            credits: [{ artistId: artistB.id, role: "primary", ...noCreditText }],
          }),
        }),
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "track",
            credits: [
              {
                artistId: artistB.id,
                role: "primary",
                ...noCreditText,
                creditedAs: "Custom Name",
              },
            ],
          }),
        }),
      ]),
    );
    expect(
      plan.writes.some(
        (write) =>
          write.type === "put" &&
          write.entity.entityType === "album" &&
          write.entity.id === unrelated.id,
      ),
    ).toBe(false);
  });

  it("credits a merged artist once where both artists had the same role", () => {
    const shared = entity({
      ...album,
      credits: [
        { artistId: artistB.id, role: "primary" },
        { artistId: artistA.id, role: "primary" },
      ],
    });
    const { writes } = planLibraryCommand(
      [artistA, artistB, shared],
      { type: "artist.merge", sourceArtistId: artistA.id, targetArtistId: artistB.id },
      userId,
      timestamp,
    );
    const merged = writes.flatMap((write) =>
      write.type === "put" && write.entity.entityType === "album" ? write.entity.credits : [],
    );
    expect(merged).toEqual([
      expect.objectContaining({ artistId: artistB.id, creditedAs: artistA.name }),
    ]);
  });

  it("moves tracks and preserves unique artwork when merging albums", () => {
    const sourceImageId = id("72");
    const targetImageId = id("73");
    const source = album;
    const target = entity({
      ...album,
      id: id("22"),
    }) as Extract<Entity, { entityType: "album" }>;
    const sourceImage = entity({
      entityType: "image",
      id: sourceImageId,
      name: "Source artwork",
      owner: { type: "album", id: source.id },
      role: "artwork",
      sourceFileId,
      width: 100,
      height: 100,
      palette: {
        algorithm: "oklab-kmeans-v1",
        dominant: "#112233",
        accent: "#84ccaf",
        swatches: [
          {
            hex: "#84ccaf",
            population: 1,
            x: 0.5,
            y: 0.5,
            lightness: 0.8,
            chroma: 0.12,
            hue: 165,
          },
        ],
      },
      ...metadata,
    });
    const targetImage = entity({
      ...sourceImage,
      id: targetImageId,
      name: "Target artwork",
      owner: {
        type: "album",
        id: target.id,
      },
    });
    const plan = planLibraryCommand(
      [source, target, sourceImage, targetImage, { ...track, albumId: source.id }],
      {
        type: "album.merge",
        sourceAlbumId: source.id,
        targetAlbumId: target.id,
        discNumbers: [],
      },
      userId,
      timestamp,
    );
    expect(plan.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "image",
            id: sourceImageId,
            owner: { type: "album", id: target.id },
            role: null,
          }),
        }),
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({
            entityType: "track",
            albumId: target.id,
          }),
        }),
        expect.objectContaining({
          type: "delete",
          entityType: "album",
          entityId: source.id,
        }),
      ]),
    );
  });

  it("deletes an album with its tracks, but no other album's", () => {
    const other = entity({ ...album, id: id("81") });
    const kept = entity({ ...track, id: id("82"), albumId: other.id });
    const { writes } = planLibraryCommand(
      [artistA, album, track, other, kept],
      {
        type: "album.delete",
        albumId: album.id,
      },
      userId,
      timestamp,
    );
    expect(writes).toHaveLength(2);
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "delete", entityType: "album", entityId: album.id }),
        expect.objectContaining({ type: "delete", entityType: "track", entityId: track.id }),
      ]),
    );
  });

  it("clears artwork without exposing image identifiers to the client command", () => {
    const image = entity({
      entityType: "image",
      id: id("80"),
      name: "Album artwork",
      owner: { type: "album", id: album.id },
      role: "artwork",
      sourceFileId,
      width: 1_000,
      height: 1_000,
      palette: {
        algorithm: "oklab-kmeans-v1",
        dominant: "#112233",
        accent: "#84ccaf",
        swatches: [
          {
            hex: "#84ccaf",
            population: 1,
            x: 0.5,
            y: 0.5,
            lightness: 0.8,
            chroma: 0.12,
            hue: 165,
          },
        ],
      },
      ...metadata,
    });
    const artworkVariant = entity({
      entityType: "imageVariant",
      id: id("81"),
      imageId: image.id,
      purpose: "artwork",
      format: "avif",
      mediaType: "image/avif",
      objectKey: `users/${userId}/images/artwork.avif`,
      byteSize: 100,
      sha256: "b".repeat(64),
      crc32: 0,
      width: 1_000,
      height: 1_000,
      ...metadata,
    });
    const plan = planLibraryCommand(
      [album, image, artworkVariant],
      {
        type: "artwork.clear",
        owner: { type: "album", id: album.id },
      },
      userId,
      timestamp,
    );
    expect(plan.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({ id: image.id, role: null }),
        }),
      ]),
    );
    expect(plan.writes).toHaveLength(1);
  });

  it("replaces a role atomically within one owner", () => {
    const current = libraryImage(id("82"), { type: "album", id: album.id }, "artwork");
    const replacement = libraryImage(id("83"), { type: "album", id: album.id }, null);
    const plan = planLibraryCommand(
      [album, current, replacement],
      {
        type: "image.role.replace",
        owner: {
          type: "album",
          id: album.id,
        },
        role: "artwork",
        imageId: replacement.id,
      },
      userId,
      timestamp,
    );

    expect(plan.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({ id: current.id, role: null }),
        }),
        expect.objectContaining({
          type: "put",
          entity: expect.objectContaining({ id: replacement.id, role: "artwork" }),
        }),
      ]),
    );
  });
});

describe("release and artist management", () => {
  it("creates a distinct edition with multiple primary credits and disc metadata", () => {
    const command = LibraryCommandSchema.parse({
      type: "album.create",
      albumId: id("22"),
      title: album.title,
      credits: [
        { artistId: artistB.id, role: "primary", creditedAs: "B" },
        { artistId: artistA.id, role: "primary", leadingJoin: " × " },
      ],
      releaseDate: { value: "2026-04-01", precision: "month" },
      discs: [{ discNumber: 2, catalog: "ABC-2", title: "Bonus" }],
    });
    const { writes } = planLibraryCommand([artistA, artistB, album], command, userId, timestamp);
    expect(writes[0]).toMatchObject({
      entity: {
        id: id("22"),
        credits: [{ creditedAs: "B" }, { artistId: artistA.id, leadingJoin: " × " }],
        discs: [{ catalog: "ABC-2" }],
      },
    });
    expect(() => planLibraryCommand([artistA], command, userId, timestamp)).toThrow();
  });

  it("creates artists with searchable aliases and rejects duplicate ids", () => {
    const command = LibraryCommandSchema.parse({
      type: "artist.create",
      artistId: artistA.id,
      name: "A",
      aliases: ["Alias"],
    });
    expect(planLibraryCommand([], command, userId, timestamp).writes[0]).toMatchObject({
      entity: { aliases: ["Alias"] },
    });
    expect(() => planLibraryCommand([artistA], command, userId, timestamp)).toThrow();
  });

  it("requires a primary artist among the credits", () => {
    const update = (credits: unknown) =>
      LibraryCommandSchema.safeParse({
        type: "track.update",
        trackId: track.id,
        patch: {
          credits,
        },
      });
    expect(update([{ artistId: artistB.id, role: "composer" }]).success).toBe(false);
    expect(update([{ artistId: artistB.id, role: "guest" }]).success).toBe(false);
    expect(EntitySchema.safeParse({ ...track, credits: [] }).success).toBe(false);
    const command = LibraryCommandSchema.parse({
      type: "track.update",
      trackId: track.id,
      patch: {
        credits: [
          { artistId: artistB.id, role: "primary" },
          { artistId: artistA.id, role: "other", roleLabel: "Strings" },
        ],
      },
    });
    const { writes } = planLibraryCommand([track, artistA, artistB], command, userId, timestamp);
    expect(writes[0]).toMatchObject({
      entity: {
        credits: [{ artistId: artistB.id }, { role: "other", roleLabel: "Strings" }],
      },
    });
  });
});

it("keeps source tags, exact CD frame offsets and silence after retitling", () => {
  const cueRange = {
    trackNumber: 2,
    startFrame: 991,
    endFrame: 5012,
    prependSilenceFrames: 0,
    appendSilenceFrames: 150,
  };
  const sourceTags = {
    artist: "Original",
    albumArtist: "Various Artists",
    title: "Initial",
  };
  const saved = EntitySchema.parse({
    ...track,
    cueRange,
    sourceTags,
  });
  const command = LibraryCommandSchema.parse({
    type: "track.update",
    trackId: track.id,
    patch: {
      title: "Edited",
    },
  });
  expect(planLibraryCommand([saved], command, userId, timestamp).writes[0]).toMatchObject({
    entity: {
      title: "Edited",
      sourceTags,
      cueRange,
    },
  });
  expect(
    EntitySchema.safeParse({
      ...track,
      cueRange: {
        ...cueRange,
        endFrame: 1,
      },
    }).success,
  ).toBe(false);
});

describe("tags", () => {
  const tag = (suffix: string, name: string) =>
    entity({
      entityType: "tag",
      id: id(suffix),
      name,
      ...metadata,
    }) as Extract<Entity, { entityType: "tag" }>;
  const bgm = tag("70", "BGM");
  const vocal = tag("71", "Vocal");

  it("creates tags with names unique regardless of case and width", () => {
    const { writes } = planLibraryCommand(
      [bgm],
      LibraryCommandSchema.parse({
        type: "tag.create",
        tagId: id("72"),
        name: "ASMR",
      }),
      userId,
      timestamp,
    );
    expect(writes).toMatchObject([
      {
        type: "put",
        entity: {
          entityType: "tag",
          name: "ASMR",
        },
      },
    ]);

    expect(() =>
      planLibraryCommand(
        [bgm],
        LibraryCommandSchema.parse({
          type: "tag.create",
          tagId: id("72"),
          name: "ｂｇｍ",
        }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError("tag_name_conflict"));
    expect(() =>
      planLibraryCommand(
        [bgm, vocal],
        LibraryCommandSchema.parse({
          type: "tag.update",
          tagId: vocal.id,
          patch: { name: "bgm" },
        }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError("tag_name_conflict"));
  });

  it("assigns only existing tags", () => {
    const { writes } = planLibraryCommand(
      [track, bgm],
      LibraryCommandSchema.parse({
        type: "track.update",
        trackId: track.id,
        patch: { tagIds: [bgm.id] },
      }),
      userId,
      timestamp,
    );
    expect(writes).toMatchObject([
      {
        type: "put",
        entity: {
          id: track.id,
          tagIds: [bgm.id],
        },
      },
    ]);
    expect(
      libraryCommandReadScope(
        LibraryCommandSchema.parse({
          type: "album.update",
          albumId: album.id,
          patch: {
            tagIds: [bgm.id],
          },
        }),
      ).keys,
    ).toContainEqual({
      entityType: "tag",
      entityId: bgm.id,
    });

    expect(() =>
      planLibraryCommand(
        [album],
        LibraryCommandSchema.parse({
          type: "album.update",
          albumId: album.id,
          patch: {
            tagIds: [bgm.id],
          },
        }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError("tag_not_found"));
    expect(
      LibraryCommandSchema.safeParse({
        type: "track.update",
        trackId: track.id,
        patch: {
          tagIds: [bgm.id, bgm.id],
        },
      }).success,
    ).toBe(false);
  });

  it("removes a deleted tag from every album and track", () => {
    const taggedAlbum = { ...album, tagIds: [bgm.id, vocal.id] };
    const taggedTrack = { ...track, tagIds: [bgm.id] };
    const { writes } = planLibraryCommand(
      [taggedAlbum, taggedTrack, bgm, vocal],
      LibraryCommandSchema.parse({
        type: "tag.delete",
        tagId: bgm.id,
      }),
      userId,
      timestamp,
    );
    expect(writes).toMatchObject([
      { type: "put", entity: { id: album.id, tagIds: [vocal.id] } },
      { type: "put", entity: { id: track.id, tagIds: [] } },
      { type: "delete", entityType: "tag", entityId: bgm.id },
    ]);
  });

  it("keeps the source album's date, discs and description when merging albums", () => {
    const year = (value: string) => ({ value: `${value}-01-01`, precision: "year" as const });
    const source = {
      ...album,
      id: id("21") as typeof album.id,
      releaseDate: year("1999"),
      description: "Liner notes",
      discs: [
        { discNumber: 1, title: null, catalog: "ABC-1" },
        { discNumber: 2, title: "Bonus", catalog: null },
      ],
    };
    const own = { ...track, id: id("51") as typeof track.id, albumId: source.id };
    const dated = { ...own, id: id("52") as typeof track.id, releaseDate: year("1990") };
    const merge = (target: typeof album, discNumbers: { from: number; to: number }[] = []) =>
      planLibraryCommand(
        [source, target, own, dated],
        LibraryCommandSchema.parse({
          type: "album.merge",
          sourceAlbumId: source.id,
          targetAlbumId: target.id,
          discNumbers,
        }),
        userId,
        timestamp,
      ).writes.flatMap((write) => (write.type === "put" ? [write.entity] : []));

    const undated = merge({ ...album, discs: [{ discNumber: 1, title: "Main", catalog: null }] });
    expect(undated).toContainEqual(
      expect.objectContaining({
        id: album.id,
        releaseDate: year("1999"),
        description: "Liner notes",
        discs: [
          { discNumber: 1, title: "Main", catalog: "ABC-1" },
          { discNumber: 2, title: "Bonus", catalog: null },
        ],
      }),
    );
    expect(undated).toContainEqual(
      expect.objectContaining({
        id: own.id,
        releaseDate: null,
      }),
    );

    const renumbered = merge(
      {
        ...album,
        discs: [{ discNumber: 1, title: "Main", catalog: null }],
      },
      [
        { from: 1, to: 2 },
        { from: 2, to: 3 },
      ],
    );
    expect(renumbered).toContainEqual(
      expect.objectContaining({
        id: album.id,
        discs: [
          { discNumber: 1, title: "Main", catalog: null },
          { discNumber: 2, title: null, catalog: "ABC-1" },
          { discNumber: 3, title: "Bonus", catalog: null },
        ],
      }),
    );
    expect(renumbered).toContainEqual(
      expect.objectContaining({
        id: own.id,
        albumId: album.id,
        discNumber: 2,
      }),
    );

    // A target with its own date keeps it; the moved tracks keep the date they had.
    const datedTarget = merge({
      ...album,
      releaseDate: year("2005"),
    });
    expect(datedTarget).toContainEqual(
      expect.objectContaining({
        id: album.id,
        releaseDate: year("2005"),
      }),
    );
    expect(datedTarget).toContainEqual(
      expect.objectContaining({
        id: own.id,
        releaseDate: year("1999"),
      }),
    );
    expect(datedTarget).toContainEqual(
      expect.objectContaining({
        id: dated.id,
        releaseDate: year("1990"),
      }),
    );
  });

  it("keeps the source album's tags when merging albums", () => {
    const source = { ...album, id: id("21") as typeof album.id, tagIds: [bgm.id, vocal.id] };
    const target = { ...album, tagIds: [vocal.id] };
    const { writes } = planLibraryCommand(
      [source, target],
      LibraryCommandSchema.parse({
        type: "album.merge",
        sourceAlbumId: source.id,
        targetAlbumId: target.id,
      }),
      userId,
      timestamp,
    );
    expect(writes).toContainEqual(
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: target.id,
          tagIds: [vocal.id, bgm.id],
        }),
      }),
    );
  });

  it("moves chosen album tags onto every track on that album in one command", () => {
    const taggedAlbum = { ...album, tagIds: [bgm.id, vocal.id] };
    const firstTrack = { ...track, id: id("51") as typeof track.id, tagIds: [vocal.id] };
    const secondTrack = { ...track, id: id("52") as typeof track.id, tagIds: [] };
    const otherAlbumTrack = {
      ...track,
      id: id("53") as typeof track.id,
      albumId: id("29") as typeof album.id,
      tagIds: [],
    };
    const { writes } = planLibraryCommand(
      [taggedAlbum, firstTrack, secondTrack, otherAlbumTrack, bgm, vocal],
      LibraryCommandSchema.parse({
        type: "album.tags.moveToTracks",
        albumId: taggedAlbum.id,
        tagIds: [bgm.id],
      }),
      userId,
      timestamp,
    );
    expect(writes).toContainEqual(
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: taggedAlbum.id,
          tagIds: [vocal.id],
        }),
      }),
    );
    expect(writes).toContainEqual(
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: firstTrack.id,
          tagIds: [vocal.id, bgm.id],
        }),
      }),
    );
    expect(writes).toContainEqual(
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: secondTrack.id,
          tagIds: [bgm.id],
        }),
      }),
    );
    expect(writes).not.toContainEqual(
      expect.objectContaining({
        entity: expect.objectContaining({
          id: otherAlbumTrack.id,
        }),
      }),
    );
  });

  it("batch-updates multiple tracks with additive and subtractive tags and metadata", () => {
    const firstTrack = { ...track, id: id("61") as typeof track.id, tagIds: [bgm.id] };
    const secondTrack = { ...track, id: id("62") as typeof track.id, tagIds: [bgm.id, vocal.id] };
    const { writes } = planLibraryCommand(
      [firstTrack, secondTrack, bgm, vocal],
      LibraryCommandSchema.parse({
        type: "track.batchUpdate",
        trackIds: [firstTrack.id, secondTrack.id],
        patch: {
          addTagIds: [vocal.id],
          removeTagIds: [bgm.id],
          genre: "Soundtrack",
        },
      }),
      userId,
      timestamp,
    );
    expect(writes).toEqual([
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: firstTrack.id,
          tagIds: [vocal.id],
          genre: "Soundtrack",
        }),
      }),
      expect.objectContaining({
        type: "put",
        entity: expect.objectContaining({
          id: secondTrack.id,
          tagIds: [vocal.id],
          genre: "Soundtrack",
        }),
      }),
    ]);
  });
});

describe("library limits", () => {
  const tags = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      entity({
        entityType: "tag",
        id: id(String(100_000 + index)),
        name: `Tag ${String(index)}`,
        ...metadata,
      }),
    );

  it("rejects creating a tag above the limit while allowing updates when already over the limit", () => {
    expect(() =>
      planLibraryCommand(
        tags(LIMITS.tags),
        LibraryCommandSchema.parse({ type: "tag.create", tagId: id("72"), name: "One more" }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError(LIMIT_EXCEEDED));
    const crowded = tags(LIMITS.tags + 1);
    expect(() =>
      planLibraryCommand(
        crowded,
        LibraryCommandSchema.parse({
          type: "tag.update",
          tagId: crowded[0]!.id,
          patch: { name: "Renamed" },
        }),
        userId,
        timestamp,
      ),
    ).not.toThrow();
  });

  it("rejects values exceeding limits while allowing unrelated edits to entities already over the limit", () => {
    const change = (entities: Entity[], command: unknown) => () =>
      planLibraryCommand(entities, LibraryCommandSchema.parse(command), userId, timestamp);
    const refusal = new LibraryCommandPlanError(LIMIT_EXCEEDED);
    const editTrack = (before: object, patch: object) =>
      change([entity({ ...track, ...before }), album, artistA, artistB], {
        type: "track.update",
        trackId: track.id,
        patch,
      });
    expect(editTrack({}, { discNumber: 999, trackNumber: 999, bpm: 9_999 })).not.toThrow();
    for (const patch of [{ discNumber: 1_000 }, { trackNumber: 1_000 }, { bpm: 10_000 }]) {
      expect(editTrack({}, patch)).toThrow(refusal);
      expect(editTrack(patch, { ...patch, title: "Renamed" })).not.toThrow();
    }

    const editAlbum = (before: number[], after: number[]) => {
      const discs = (numbers: number[]) => numbers.map((discNumber) => ({ discNumber }));
      return change([entity({ ...album, discs: discs(before) }), artistA], {
        type: "album.update",
        albumId: album.id,
        patch: { discs: discs(after) },
      });
    };
    expect(editAlbum([], [1, 999])).not.toThrow();
    expect(editAlbum([], [1, 1_000])).toThrow(refusal);
    expect(editAlbum([2_024], [1, 2_024])).not.toThrow();

    const names = (count: number, prefix = "Name") =>
      Array.from({ length: count }, (_, index) => `${prefix} ${String(index)}`);
    const editArtist = (before: number, after: number) =>
      change(
        [
          entity({
            ...artistA,
            aliases: names(before),
          }),
        ],
        {
          type: "artist.update",
          artistId: artistA.id,
          patch: {
            aliases: names(after),
          },
        },
      );
    expect(editArtist(0, LIMITS.artistAliases)).not.toThrow();
    expect(editArtist(0, LIMITS.artistAliases + 1)).toThrow(refusal);
    expect(editArtist(LIMITS.artistAliases + 2, LIMITS.artistAliases + 1)).not.toThrow();
    // Artist merge combines aliases without silently dropping any, so exceeding the limit is rejected.
    const merge = change(
      [
        entity({ ...artistA, aliases: names(LIMITS.artistAliases - 1) }),
        entity({ ...artistB, aliases: names(1, "Other") }),
      ],
      {
        type: "artist.merge",
        sourceArtistId: artistB.id,
        targetArtistId: artistA.id,
      },
    );
    expect(merge).toThrow(refusal);
  });

  it("rejects moving an image to an owner already at its image limit", () => {
    const full = Array.from({ length: LIMITS.otherImages }, (_, index) =>
      libraryImage(id(String(200_000 + index)), { type: "playlist", id: playlist.id }, null),
    );
    const moved = libraryImage(id("300000"), { type: "album", id: album.id }, null);
    expect(() =>
      planLibraryCommand(
        [playlist, album, moved, ...full],
        LibraryCommandSchema.parse({
          type: "image.move",
          imageId: moved.id,
          owner: { type: "playlist", id: playlist.id },
        }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError(LIMIT_EXCEEDED));
  });

  it("rejects moving an attachment to an album already at its attachment limit", () => {
    const attachment = (suffix: string, albumId: string) =>
      entity({
        entityType: "attachment",
        id: id(suffix),
        name: "rip.log",
        albumId,
        sourceFileId: id(suffix),
        ...metadata,
      });
    const other = entity({ ...album, id: id("21") });
    const moved = attachment("300000", other.id);
    const move = (count: number) =>
      planLibraryCommand(
        [
          album,
          other,
          moved,
          ...Array.from({ length: count }, (_, index) =>
            attachment(String(200_000 + index), album.id),
          ),
        ],
        LibraryCommandSchema.parse({
          type: "attachment.move",
          attachmentId: moved.id,
          albumId: album.id,
        }),
        userId,
        timestamp,
      );
    expect(move(LIMITS.albumAttachments - 1).writes).toHaveLength(1);
    expect(() => move(LIMITS.albumAttachments)).toThrow(
      new LibraryCommandPlanError(LIMIT_EXCEEDED),
    );
  });

  it("rejects adding tracks beyond the playlist entry limit", () => {
    const long = entity({
      ...playlist,
      entries: Array.from({ length: LIMITS.playlistTracks }, (_, index) => ({
        id: id(String(400_000 + index)),
        trackId: track.id,
      })),
    }) as Extract<Entity, { entityType: "playlist" }>;
    expect(() =>
      planLibraryCommand(
        [long, track],
        LibraryCommandSchema.parse({
          type: "playlist.tracks.add",
          playlistId: long.id,
          trackIds: [track.id],
        }),
        userId,
        timestamp,
      ),
    ).toThrow(new LibraryCommandPlanError(LIMIT_EXCEEDED));
  });
});
