import { randomUUIDv7 } from "node:crypto";

import { parseCueSheet, type CueSheet } from "@streamist/core/cue";
import { TransformCommandSchema, type TransformCommand } from "@streamist/core/ingest";
import { expect, it, vi } from "vite-plus/test";

import { materializeIngest, recordSourceDigests } from "../src/library/ingest.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { planUploadTracks } from "../src/uploads/transform-variants.ts";
import { audioAnalysis, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("records uploaded files in their source", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const sourceId = randomUUIDv7();
    const file = (sourceFileId: string) => ({
      sourceId,
      sourceFileId,
      kind: "audio" as const,
      filename: "take.flac",
      mediaType: "audio/flac",
      byteSize: 4,
      // Clients need not declare digests; the transcoder measures audio when it reads it.
      sha256: null,
      crc32: null,
      objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      cueBinding: null,
    });
    const first = randomUUIDv7();
    expect(library.storeUploadedFile(caller, file(first))).toEqual({ ok: true, data: null });
    const sourceCreatedAt = () =>
      db.prepare("SELECT created_at AS createdAt FROM sources").get()?.createdAt;
    const createdAt = sourceCreatedAt();
    expect(library.storeUploadedFile(caller, file(randomUUIDv7()))).toEqual({
      ok: true,
      data: null,
    });
    // A second file joins the source without renaming when it began.
    expect(sourceCreatedAt()).toBe(createdAt);
    expect(db.prepare("SELECT COUNT(*) AS n FROM source_files").get()?.n).toBe(2);
    const digests = () =>
      db.prepare("SELECT id, sha256, crc32 FROM source_files ORDER BY id").all();
    expect(digests()).toEqual([
      { id: first, sha256: null, crc32: null },
      { id: expect.any(String), sha256: null, crc32: null },
    ]);
    // A succeeded ingest gives its source what the transcoder measured.
    const command = { userId, itemId: randomUUIDv7(), sourceFileId: first } as TransformCommand;
    library.ctx.storage.transactionSync(() =>
      recordSourceDigests(library, command, {
        byteSize: 4,
        sha256: "c".repeat(64),
        crc32: 0xcbf4_3926,
      }),
    );
    expect(digests()).toEqual([
      { id: first, sha256: "c".repeat(64), crc32: 0xcbf4_3926 },
      { id: expect.any(String), sha256: null, crc32: null },
    ]);
  } finally {
    db.close();
  }
});

it("matches ingest artists by name when each result is imported", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const existingId = randomUUIDv7();
    data(
      library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "artist.create", artistId: existingId, name: "Björk" },
      }),
    );
    // Two ingests planned before either is imported both name the same new artist.
    const ingest = (filename: string, trackArtist: string) => {
      const [planned] = planUploadTracks(userId, filename);
      const sourceFileId = randomUUIDv7();
      data(
        library.storeUploadedFile(caller, {
          sourceId: randomUUIDv7(),
          sourceFileId,
          kind: "audio",
          filename,
          mediaType: "audio/flac",
          byteSize: 1,
          sha256: "a".repeat(64),
          crc32: 0,
          objectKey: `users/${userId}/sources/${filename}`,
          cueBinding: null,
        }),
      );
      const command = TransformCommandSchema.parse({
        schemaVersion: 1,
        idempotencyKey: `transform:${userId}:${filename}:${"a".repeat(64)}`,
        userId,
        jobId: randomUUIDv7(),
        itemId: randomUUIDv7(),
        sourceFileId,
        sourceObjectKey: `users/${userId}/sources/${filename}`,
        expectedSourceSha256: "a".repeat(64),
        artifacts: planned!.variants,
        ingestPlan: {
          album: { id: randomUUIDv7(), title: filename, artistNames: ["  BJÖRK "] },
          tracks: [
            {
              id: planned!.id,
              title: filename,
              artistNames: [trackArtist],
              trackNumber: 1,
              discNumber: 1,
              durationMs: 1_000,
              artifactIds: planned!.artifactIds,
            },
          ],
        },
      });
      const artifacts = command.artifacts.map((artifact) => ({
        outcome: "ready" as const,
        artifactId: artifact.artifactId,
        objectKey: artifact.destinationObjectKey,
        byteSize: 1,
        sha256: "b".repeat(64),
        crc32: 0,
        durationMs: 1_000,
        analysis: audioAnalysis(),
      }));
      return () => {
        library.ctx.storage.transactionSync(() => materializeIngest(library, command, artifacts));
      };
    };
    const first = ingest("one.flac", "New Artist");
    const second = ingest("two.flac", "new artist");
    first();
    second();

    const artists = db.prepare("SELECT id, name FROM artists ORDER BY name").all();
    expect(artists).toEqual([
      { id: existingId, name: "Björk" },
      { id: expect.any(String), name: "New Artist" },
    ]);
    const credits = db
      .prepare(
        `SELECT 0 AS kind, artist_id AS artistId FROM album_credits WHERE position = 0
          UNION ALL SELECT 1, artist_id FROM track_credits WHERE position = 0
          ORDER BY kind`,
      )
      .all()
      .map(({ artistId }) => artistId);
    const newArtistId = artists[1]?.id;
    expect(credits).toEqual([existingId, existingId, newArtistId, newArtistId]);
  } finally {
    db.close();
  }
});

it("commits a source idempotently and rejects mismatched destination or executor", async () => {
  const { library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const sourceId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  const commit = {
    sourceId,
    executor: "local" as const,
    files: [
      {
        sourceFileId,
        objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
        filename: "take.flac",
        kind: "audio" as const,
        sha256: "a".repeat(64),
        cueBinding: null,
        lyrics: "[00:01.00]One",
        imageOwner: null,
      },
    ],
    cueSheets: [],
  };

  const first = data(library.commitSource(caller, commit));
  expect(first.created).toBe(true);
  expect(first.queue).toEqual([]);
  const [item] = data(library.jobItems(first.job.id)).items;
  expect(item?.command.ingestPlan?.tracks[0]).toMatchObject({
    artistNames: ["Unknown Artist"],
    lyrics: "[00:01.00]One",
  });

  const again = data(library.commitSource(caller, commit));
  expect(again).toMatchObject({ created: false, job: { id: first.job.id }, queue: [] });
  expect(library.commitSource(caller, { ...commit, executor: "cloud" })).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(library.commitSource(caller, { ...commit, discNumber: 2 })).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(
    library.commitSource(caller, {
      ...commit,
      sourceId: randomUUIDv7(),
      targetAlbumId: randomUUIDv7(),
    }),
  ).toMatchObject({ ok: false, status: 404 });
});

it("binds unbound audio files to matching CUE FILE directives regardless of upload order", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const sourceId = randomUUIDv7();
    const sheet = parseCueSheet(
      [
        'TITLE "Record"',
        'FILE "Disc 1.wav" WAVE',
        "  TRACK 01 AUDIO",
        "    INDEX 01 00:00:00",
        'FILE "Disc 2.wav" WAVE',
        "  TRACK 02 AUDIO",
        "    INDEX 01 00:00:00",
      ].join("\n"),
    );
    const stored = (filename: string, kind: "audio" | "cueSheet") => {
      const sourceFileId = randomUUIDv7();
      const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
      data(
        library.storeUploadedFile(caller, {
          sourceId,
          sourceFileId,
          kind,
          filename,
          mediaType: kind === "audio" ? "audio/flac" : "application/x-cue",
          byteSize: 4,
          sha256: null,
          crc32: null,
          objectKey,
          cueBinding: null,
        }),
      );
      return {
        sourceFileId,
        objectKey,
        filename,
        kind,
        sha256: null,
        cueBinding: null,
        imageOwner: null,
      };
    };
    // Uploaded in any order, the audio taking its own extension rather than the sheet's.
    const second = stored("Disc 2.flac", "audio");
    const cue = stored("Record.cue", "cueSheet");
    const first = stored("Disc 1.flac", "audio");
    data(
      library.commitSource(caller, {
        sourceId,
        executor: "cloud",
        files: [second, cue, first],
        cueSheets: [{ sourceFileId: cue.sourceFileId, sheet }],
      }),
    );
    expect(
      db
        .prepare(
          `SELECT filename, cue_sheet_file_id AS sheet, cue_file_index AS fileIndex,
                  cue_file_name AS name
             FROM source_files WHERE kind = 'audio' ORDER BY filename`,
        )
        .all(),
    ).toEqual([
      { filename: "Disc 1.flac", sheet: cue.sourceFileId, fileIndex: 0, name: "Disc 1.wav" },
      { filename: "Disc 2.flac", sheet: cue.sourceFileId, fileIndex: 1, name: "Disc 2.wav" },
    ]);
  } finally {
    db.close();
  }
});

it("truncates oversized filenames and CUE sheet names to library field limits on commit", async () => {
  const { library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const long = "a".repeat(600);
  const plan = (sheet?: CueSheet) => {
    const sourceId = randomUUIDv7();
    const file = (kind: "audio" | "cueSheet" | "image", filename: string) => {
      const sourceFileId = randomUUIDv7();
      const stored = {
        sourceFileId,
        objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
        filename,
        kind,
        sha256: null,
        cueBinding: null,
      };
      const mediaType = "application/octet-stream";
      data(
        library.storeUploadedFile(caller, {
          ...stored,
          sourceId,
          mediaType,
          byteSize: 4,
          crc32: null,
        }),
      );
      return { ...stored, imageOwner: null };
    };
    const cue = sheet ? file("cueSheet", "disc.cue") : null;
    const { job } = data(
      library.commitSource(caller, {
        sourceId,
        executor: "local",
        files: [
          file("audio", sheet ? "disc.wav" : `${long}.flac`),
          file("image", `${long}.jpg`),
          ...(cue ? [cue] : []),
        ],
        cueSheets: cue && sheet ? [{ sourceFileId: cue.sourceFileId, sheet }] : [],
      }),
    );
    const commands = data(library.jobItems(job.id)).items.map(({ command }) => command);
    return {
      audio: commands.find(({ imageIngestPlan }) => !imageIngestPlan),
      image: commands.find(({ imageIngestPlan }) => imageIngestPlan),
    };
  };

  const { audio, image } = plan();
  expect(audio?.ingestPlan).toMatchObject({
    album: { title: "a".repeat(512) },
    tracks: [{ title: "a".repeat(512) }],
  });
  expect(image?.imageIngestPlan?.name).toBe("a".repeat(512));

  const { audio: split } = plan(
    parseCueSheet(`TITLE "${long}"
PERFORMER "${long}"
FILE "disc.wav" WAVE
TRACK 01 AUDIO
  TITLE "${long}"
  ISRC ${long}
  FLAGS ${long}
  PREGAP 99:00:00
  INDEX 01 00:00:00`),
  );
  expect(split?.ingestPlan).toMatchObject({
    album: { title: "a".repeat(512), artistNames: ["a".repeat(512)] },
    tracks: [{ title: "a".repeat(512), isrc: "a".repeat(128), cueFlags: ["a".repeat(64)] }],
  });
  expect(split?.artifacts[0]?.spec).toMatchObject({ cueRange: { prependSilenceFrames: 60 * 75 } });
});
