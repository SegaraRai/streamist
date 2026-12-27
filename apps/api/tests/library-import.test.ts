import { randomUUIDv7 } from "node:crypto";

import { PullChangesResponseSchema } from "@streamist/core/api";
import { LibraryImportResultSchema } from "@streamist/core/ingest";
import { RepairReportSchema } from "@streamist/core/maintenance";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, data, listedBucket, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

const sha256 = "a".repeat(64);
const swatch = {
  hex: "#102030",
  population: 1,
  x: 0,
  y: 0,
  lightness: 0.2,
  chroma: 0,
  hue: 0,
};

/** A small library of every entity kind, as an importer would describe it. */
function library(userId: string) {
  const record = {
    userId,
    revision: 7,
    createdAt: "2019-04-01T00:00:00.000Z",
    updatedAt: "2020-05-06T07:08:09.000Z",
  };
  const id = () => randomUUIDv7();
  const keyOf = (name: string) => `users/${userId}/imported/${name}`;
  const artist = {
    entityType: "artist",
    id: id(),
    name: "Artist",
    ...record,
  };
  const tag = {
    entityType: "tag",
    id: id(),
    name: "Favourite",
    ...record,
  };
  const album = {
    entityType: "album",
    id: id(),
    title: "Album",
    credits: [{ artistId: artist.id, role: "primary" }],
    tagIds: [tag.id],
    ...record,
  };
  const source = {
    entityType: "source",
    id: id(),
    kind: "migration",
    ...record,
  };
  const file = (kind: string, name: string, extra: object = {}) => ({
    entityType: "sourceFile",
    id: id(),
    sourceId: source.id,
    kind,
    filename: name,
    mediaType: "application/octet-stream",
    objectKey: keyOf(name),
    byteSize: 10,
    sha256,
    crc32: 0,
    ...record,
    ...extra,
  });
  const cueSheet = file("cueSheet", "album.cue");
  const audio = file("audio", "album.flac", {
    cueSheetFileId: cueSheet.id,
    cueFileIndex: 0,
    cueFileName: "album.flac",
  });
  const cover = file("image", "cover.png");
  const track = {
    entityType: "track",
    id: id(),
    title: "Track",
    albumId: album.id,
    credits: [{ artistId: artist.id, role: "primary" }],
    sourceFileId: audio.id,
    trackNumber: 1,
    durationMs: 1_000,
    lyrics: "Line one\nLine two",
    ...record,
  };
  const variant = {
    entityType: "audioVariant",
    id: id(),
    trackId: track.id,
    purpose: "stream",
    format: "opus",
    mediaType: "audio/ogg; codecs=opus",
    objectKey: keyOf("track.opus"),
    byteSize: 20,
    sha256,
    crc32: 0,
    durationMs: 1_000,
    ...record,
  };
  const image = {
    entityType: "image",
    id: id(),
    name: "Cover",
    owner: { type: "album", id: album.id },
    role: "artwork",
    sourceFileId: cover.id,
    width: 10,
    height: 10,
    palette: {
      algorithm: "oklab-kmeans-v1",
      dominant: "#102030",
      accent: "#102030",
      swatches: [swatch],
    },
    ...record,
  };
  const thumbnail = {
    entityType: "imageVariant",
    id: id(),
    imageId: image.id,
    purpose: "thumbnail",
    format: "avif",
    mediaType: "image/avif",
    objectKey: keyOf("cover.avif"),
    byteSize: 30,
    sha256,
    crc32: 0,
    width: 10,
    height: 10,
    ...record,
  };
  const playlist = {
    entityType: "playlist",
    id: id(),
    title: "Playlist",
    entries: [{ id: id(), trackId: track.id }],
    ...record,
  };
  // Dependents first: the import orders them itself.
  const entities = [
    thumbnail,
    playlist,
    variant,
    image,
    track,
    audio,
    cueSheet,
    cover,
    album,
    source,
    tag,
    artist,
  ];
  const objects = new Map(
    [cueSheet, audio, cover, variant, thumbnail].map(({ objectKey, byteSize }) => [
      objectKey,
      byteSize,
    ]),
  );
  return {
    entities,
    objects,
    artist,
    album,
    track,
    audio,
    cueSheet,
    image,
    record,
  };
}

async function importer() {
  const { db, library: lib } = await openLibrary();
  const objects = new Map<string, number>();
  Object.assign(lib, {
    env: {
      MEDIA: {
        ...listedBucket(() => objects.keys()),
        head: async (objectKey: string) =>
          objects.has(objectKey) ? { size: objects.get(objectKey) } : null,
      },
    },
  });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const send = (batchId: string, batch: unknown) =>
    lib.importLibraryBatch({ batchId, userId, batch });
  const revision = () =>
    (db.prepare("SELECT revision FROM library_state").get() as { revision: number }).revision;
  return { db, lib, objects, userId, caller, send, revision };
}

it("imports a full library regardless of entity order and preserves timestamps", async () => {
  const { db, lib, objects, userId, caller, send } = await importer();
  try {
    const data0 = library(userId);
    data0.objects.forEach((size, key) => objects.set(key, size));
    const before = PullChangesResponseSchema.parse(
      lib.sync(caller, {
        after: 0,
      }),
    );
    const result = LibraryImportResultSchema.parse(
      data(
        await send("batch-1", {
          entities: data0.entities,
          trackAnalyses: [{ trackId: data0.track.id, analysis: audioAnalysis(-9) }],
          sourceFileTags: [
            {
              sourceFileId: data0.audio.id,
              tags: [{ format: "vorbis", key: "MOOD", value: "Calm" }],
            },
          ],
        }),
      ),
    );
    expect(result).toEqual({ outcome: "applied", revision: 1, count: 12 });

    const synced = PullChangesResponseSchema.parse(
      lib.sync(caller, {
        after: 0,
      }),
    );
    if (!synced.ok || !before.ok) {
      throw new Error("sync failed");
    }
    // Bulk import emits no sync events, forcing clients to load a full snapshot.
    expect(synced.data.mode).toBe("snapshot");
    const track = synced.data.entities.find((entity) => entity.id === data0.track.id);
    expect(track).toMatchObject({
      createdAt: data0.record.createdAt,
      updatedAt: data0.record.updatedAt,
      revision: 1,
      analysis: { integratedLufs: -9 },
      // The track references the CUE sheet that split it from its source audio file, with a download path.
      sourceFile: {
        filename: "album.flac",
        cueSheet: {
          filename: "album.cue",
          byteSize: 10,
          downloadPath: `/media/source/${data0.cueSheet.id}`,
        },
      },
    });
    expect(track?.entityType === "track" && track.variants).toHaveLength(1);
    // An uploaded image carries its own file; embedded artwork would carry none.
    expect(synced.data.entities.find((entity) => entity.id === data0.image.id)).toMatchObject({
      sourceFile: { filename: "cover.png", kind: "image", byteSize: 10 },
    });
    expect(synced.data.entities.find((entity) => entity.id === data0.album.id)).toMatchObject({
      artwork: { sources: [{ width: 10 }] },
      tagIds: [expect.any(String)],
    });
    expect(db.prepare("SELECT tags FROM source_file_tags").all()).toHaveLength(1);

    // Three originals of 10 bytes, and the converted track and cover.
    expect(data(lib.usage())).toMatchObject({ sourceBytes: 30, variantBytes: 50 });

    // The library's own check finds nothing to repair, and its report parses.
    expect(RepairReportSchema.parse(data(await lib.repair(false, userId)))).toMatchObject({
      danglingPlaylistEntries: 0,
      danglingImageOwners: 0,
      danglingTrackAlbumIds: 0,
      danglingTrackArtistIds: 0,
      orphanVariants: 0,
    });

    expect(data(await send("batch-1", { entities: [] }))).toEqual({
      ...result,
      outcome: "duplicate",
    });

    // Subsequent batches may reference entities created by earlier batches.
    const second = data(
      await send("batch-2", {
        entities: [{ ...data0.artist, entityType: "artist", id: randomUUIDv7(), name: "Other" }],
      }),
    );
    expect(second).toMatchObject({ outcome: "applied", revision: 2, count: 1 });
  } finally {
    db.close();
  }
});

it("rejects an inconsistent import batch without writing any changes", async () => {
  const { db, objects, userId, send, revision } = await importer();
  try {
    const data0 = library(userId);
    data0.objects.forEach((size, key) => objects.set(key, size));
    const [thumbnail] = data0.entities;
    objects.set((thumbnail as { objectKey: string }).objectKey, 1);
    const refused = await send("refused", {
      entities: [
        ...data0.entities.filter((entity) => entity !== data0.artist),
        { entityType: "tag", id: randomUUIDv7(), name: "FAVOURITE", ...data0.record },
        { ...data0.audio, id: randomUUIDv7(), objectKey: "users/someone-else/a.flac" },
      ],
    });
    expect(refused).toMatchObject({ ok: false, status: 400 });
    const errors = refused.ok ? [] : (refused.details?.errors ?? []);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/names missing artist:/u),
        expect.stringMatching(/has no audio analysis/u),
        expect.stringMatching(/has the name of tag:/u),
        expect.stringMatching(/outside users\//u),
      ]),
    );
    expect(revision()).toBe(0);

    const stale = await send("stale", {
      entities: data0.entities,
      trackAnalyses: [{ trackId: data0.track.id, analysis: audioAnalysis() }],
    });
    expect(stale.ok ? [] : stale.details?.errors).toEqual([
      expect.stringMatching(/has 1 bytes, not 30/u),
    ]);
    expect(revision()).toBe(0);

    const accounts = await send("accounts", {
      entities: [
        { entityType: "user", id: userId, username: "u", displayName: "U", ...data0.record },
      ],
    });
    expect(accounts).toMatchObject({ ok: false, status: 400, message: "Invalid import batch" });
  } finally {
    db.close();
  }
});

it("rejects an import batch if its referenced album is deleted during R2 verification", async () => {
  const { db, lib, objects, userId, caller, send, revision } = await importer();
  try {
    const { entities, album, track, objects: stored } = library(userId);
    stored.forEach((size, key) => objects.set(key, size));
    const tracks = entities.filter(({ entityType }) =>
      ["track", "audioVariant"].includes(entityType),
    );
    data(
      await send("batch-1", {
        entities: entities.filter(({ entityType }) =>
          ["artist", "tag", "album", "source", "sourceFile"].includes(entityType),
        ),
        trackAnalyses: [],
        sourceFileTags: [],
      }),
    );
    const head = lib.env.MEDIA.head.bind(lib.env.MEDIA);
    lib.env.MEDIA.head = async (key: string) => {
      if (revision() === 1) {
        lib.execute(caller, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: 1,
          createdAt: new Date().toISOString(),
          command: {
            type: "album.delete",
            albumId: album.id,
          },
        });
      }
      return head(key);
    };
    const refused = await send("batch-2", {
      entities: tracks,
      trackAnalyses: [
        {
          trackId: track.id,
          analysis: audioAnalysis(-9),
        },
      ],
      sourceFileTags: [],
    });
    expect(refused).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(JSON.stringify(refused)).toContain(`names missing album:${album.id}`);
    expect(db.prepare("SELECT 1 FROM tracks").all()).toEqual([]);
  } finally {
    db.close();
  }
});
