import { randomUUIDv7 } from "node:crypto";

import { TransformCommandSchema, TransformResultSchema } from "@streamist/core/ingest";
import { EntitySchema, SourceFileSchema, SourceSchema, type Entity } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import { materializeEntities } from "../src/library/entities.ts";
import { materializeIngest, storeSourceFileTags } from "../src/library/ingest.ts";
import { audioAnalysis, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

const sha256 = "a".repeat(64);

async function ingest(useSourceMetadata: boolean, lyrics?: string) {
  const { db, library } = await openLibrary();
  const now = new Date().toISOString();
  const userId = randomUUIDv7();
  const sourceId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  const artifactId = randomUUIDv7();
  const record = { userId, revision: 0, createdAt: now, updatedAt: now };
  const command = TransformCommandSchema.parse({
    schemaVersion: 1,
    idempotencyKey: "ingest-tags-test",
    userId,
    jobId: randomUUIDv7(),
    itemId: randomUUIDv7(),
    sourceFileId,
    sourceObjectKey: "source.flac",
    expectedSourceSha256: sha256,
    artifacts: [
      {
        artifactId,
        variantId: randomUUIDv7(),
        destinationObjectKey: "track.opus",
        spec: {
          kind: "audio",
          format: "opus",
          bitrateKbps: 128,
          qualityTier: "mobile",
        },
      },
    ],
    ingestPlan: {
      useSourceMetadata,
      album: {
        id: randomUUIDv7(),
        title: "Planned",
        artistNames: ["Planned"],
      },
      tracks: [
        {
          id: randomUUIDv7(),
          title: "Planned",
          artistNames: ["Planned"],
          trackNumber: 1,
          discNumber: 1,
          durationMs: 1_000,
          artifactIds: [artifactId],
          ...(lyrics ? { lyrics } : {}),
        },
      ],
    },
  });
  const { sourceMetadata, rawSourceTags } = TransformResultSchema.parse({
    schemaVersion: 1,
    idempotencyKey: command.idempotencyKey,
    jobId: command.jobId,
    itemId: command.itemId,
    source: {
      byteSize: 4,
      sha256,
      crc32: 0,
    },
    sourceMetadata: {
      artist: "First",
      // Width and case do not make another artist.
      artists: ["First", "Second", "FIRST"],
      composer: "First",
      lyrics: "Line one\nLine two",
      bpm: 128.5,
      releaseDate: {
        value: "2001-01-01",
        precision: "day",
      },
    },
    rawSourceTags: [
      {
        format: "flac",
        key: "CUSTOM",
        value: "Kept",
      },
    ],
    artifacts: [],
  });
  library.ctx.storage.transactionSync(() => {
    materializeEntities(
      library,
      command,
      [
        {
          entityType: "source",
          ...SourceSchema.parse({
            id: sourceId,
            kind: "upload",
            ...record,
          }),
        },
        {
          entityType: "sourceFile",
          ...SourceFileSchema.parse({
            id: sourceFileId,
            sourceId,
            kind: "audio",
            filename: "source.flac",
            mediaType: "audio/flac",
            objectKey: "source.flac",
            byteSize: 1,
            sha256,
            crc32: 0,
            ...record,
          }),
        },
      ],
      now,
    );
    materializeIngest(
      library,
      command,
      [
        {
          outcome: "ready",
          artifactId: command.artifacts[0]!.artifactId,
          objectKey: "track.opus",
          byteSize: 1,
          sha256,
          crc32: 0,
          durationMs: 1_000,
          analysis: audioAnalysis(),
        },
      ],
      sourceMetadata,
    );
    storeSourceFileTags(library, command.sourceFileId, rawSourceTags);
  });
  const entities = db
    .prepare("SELECT payload FROM entities WHERE entity_type IN ('artist', 'album', 'track')")
    .all()
    .map(({ payload }) => EntitySchema.parse(JSON.parse(String(payload))));
  const find = <T extends Entity["entityType"]>(type: T) =>
    entities.filter(
      (entity): entity is Extract<Entity, { entityType: T }> => entity.entityType === type,
    );
  const names = new Map(find("artist").map(({ id, name }) => [id as string, name]));
  const credits = (entity: { credits: { artistId: string; role: string }[] }) =>
    entity.credits.map(({ artistId, role }) => [names.get(artistId), role]);
  const tags = db.prepare("SELECT source_file_id, tags FROM source_file_tags").all();
  db.close();
  return { album: find("album")[0]!, track: find("track")[0]!, credits, tags, sourceFileId };
}

it("fills a lone file's track from its tags", async () => {
  const { album, track, credits, tags, sourceFileId } = await ingest(true);
  expect(track).toMatchObject({ lyrics: "Line one\nLine two", bpm: 128.5, releaseDate: null });
  // The album holds the date; New Year's Day stays a day.
  expect(album.releaseDate).toEqual({ value: "2001-01-01", precision: "day" });
  expect(credits(track)).toEqual([
    ["First", "primary"],
    ["Second", "primary"],
    ["First", "composer"],
  ]);
  expect(credits(album)).toEqual([
    ["First", "primary"],
    ["Second", "primary"],
  ]);
  expect(track.sourceTags).toMatchObject({
    artists: ["First", "Second", "FIRST"],
    bpm: 128.5,
  });
  expect(track.sourceTags).not.toHaveProperty("lyrics");
  expect(tags).toEqual([
    {
      source_file_id: sourceFileId,
      tags: JSON.stringify([
        {
          format: "flac",
          key: "CUSTOM",
          value: "Kept",
        },
      ]),
    },
  ]);
});

it("takes lyrics from a file beside the audio before those in its tags", async () => {
  const { track } = await ingest(true, "[00:01.00]Line one");
  expect(track.lyrics).toBe("[00:01.00]Line one");
});

it("does not give a CUE sheet's tracks the lyrics of the whole file", async () => {
  const { track, credits, tags } = await ingest(false);
  expect(track).toMatchObject({ lyrics: null, bpm: null });
  expect(credits(track)).toEqual([["Planned", "primary"]]);
  expect(tags).toHaveLength(1);
});

it("resolves an artist alias on ingest and keeps the tag wording in creditedAs", async () => {
  const { db, library } = await openLibrary();
  try {
    const now = new Date().toISOString();
    const userId = randomUUIDv7();
    const existingArtistId = randomUUIDv7();
    const sourceId = randomUUIDv7();
    const sourceFileId = randomUUIDv7();
    const artifactId = randomUUIDv7();
    const record = { userId, revision: 0, createdAt: now, updatedAt: now };
    library.execute(
      { userId, ownerName: "Owner", profileId: null, mediaOrigin: null },
      {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: 0,
        createdAt: now,
        command: {
          type: "artist.create",
          artistId: existingArtistId,
          name: "Hearts",
          aliases: ["Hearts / AMUSE CRAFT"],
        },
      },
    );
    const command = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: "ingest-alias-test",
      userId,
      jobId: randomUUIDv7(),
      itemId: randomUUIDv7(),
      sourceFileId,
      sourceObjectKey: "source.flac",
      expectedSourceSha256: sha256,
      artifacts: [
        {
          artifactId,
          variantId: randomUUIDv7(),
          destinationObjectKey: "track.opus",
          spec: {
            kind: "audio",
            format: "opus",
            bitrateKbps: 128,
            qualityTier: "mobile",
          },
        },
      ],
      ingestPlan: {
        useSourceMetadata: true,
        album: {
          id: randomUUIDv7(),
          title: "Soundtrack",
          artistNames: ["Hearts / AMUSE CRAFT"],
        },
        tracks: [
          {
            id: randomUUIDv7(),
            title: "Opening",
            artistNames: ["Hearts / AMUSE CRAFT"],
            trackNumber: 1,
            discNumber: 1,
            durationMs: 1_000,
            artifactIds: [artifactId],
          },
        ],
      },
    });
    library.ctx.storage.transactionSync(() => {
      materializeEntities(
        library,
        command,
        [
          {
            entityType: "source",
            ...SourceSchema.parse({
              id: sourceId,
              kind: "upload",
              ...record,
            }),
          },
          {
            entityType: "sourceFile",
            ...SourceFileSchema.parse({
              id: sourceFileId,
              sourceId,
              kind: "audio",
              filename: "source.flac",
              mediaType: "audio/flac",
              objectKey: "source.flac",
              byteSize: 4,
              sha256,
              ...record,
            }),
          },
        ],
        now,
      );
      materializeIngest(
        library,
        command,
        [
          {
            artifactId,
            outcome: "ready",
            objectKey: "track.opus",
            byteSize: 4,
            sha256,
            crc32: 0,
            durationMs: 1_000,
            analysis: audioAnalysis(),
          },
        ],
        {
          artist: "Hearts / AMUSE CRAFT",
          albumArtist: "Hearts / AMUSE CRAFT",
        },
      );
    });
    const entities = db
      .prepare(
        "SELECT payload FROM entities WHERE deleted = 0 AND entity_type IN ('artist', 'album', 'track')",
      )
      .all()
      .map(({ payload }) => EntitySchema.parse(JSON.parse(String(payload))));
    const artists = entities.filter((entity) => entity.entityType === "artist");
    const album = entities.find((entity) => entity.entityType === "album");
    const track = entities.find((entity) => entity.entityType === "track");
    expect(artists).toHaveLength(1);
    expect(artists[0]?.id).toBe(existingArtistId);
    expect(album?.credits).toEqual([
      {
        artistId: existingArtistId,
        creditedAs: "Hearts / AMUSE CRAFT",
        leadingJoin: null,
        role: "primary",
        roleLabel: null,
      },
    ]);
    expect(track?.credits).toEqual([
      {
        artistId: existingArtistId,
        creditedAs: "Hearts / AMUSE CRAFT",
        leadingJoin: null,
        role: "primary",
        roleLabel: null,
      },
    ]);
  } finally {
    db.close();
  }
});
