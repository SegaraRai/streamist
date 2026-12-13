import { describe, expect, it } from "vite-plus/test";

import {
  CheckpointUploadPartsRequestSchema,
  CommitUploadSourceRequestSchema,
  CreateUploadRequestSchema,
  ImageSchema,
  OfflineMutationEnvelopeSchema,
  TransformCommandSchema,
  UserIdSchema,
} from "../src/index.ts";

describe("wire schemas", () => {
  const sourceId = "0198f4ec-7bb9-7000-8000-000000000010";
  const cueSheetSourceFileId = "0198f4ec-7bb9-7000-8000-000000000011";
  const audioUpload = {
    sourceId,
    filename: "SIRI-0003.flac",
    mediaType: "audio/flac; codecs=flac",
    byteSize: 42,
    sha256: "a".repeat(64),
    kind: "audio" as const,
  };

  it("allows audio to share a source and accepts an explicit CUE binding", () => {
    expect(CreateUploadRequestSchema.safeParse(audioUpload).success).toBe(true);
    expect(
      CreateUploadRequestSchema.safeParse({
        ...audioUpload,
        cueBinding: {
          cueSheetSourceFileId,
          cueFileIndex: 0,
          cueFileName: "SIRI-0003.wav",
        },
      }).success,
    ).toBe(true);
  });

  it("requires a bounded non-empty source file set when committing an upload bundle", () => {
    expect(
      CommitUploadSourceRequestSchema.safeParse({ sourceFileIds: [cueSheetSourceFileId] }).success,
    ).toBe(true);
    expect(CommitUploadSourceRequestSchema.safeParse({ sourceFileIds: [] }).success).toBe(false);
    expect(
      CommitUploadSourceRequestSchema.safeParse({ sourceFileIds: Array(257).fill(sourceId) })
        .success,
    ).toBe(false);
  });

  it("limits supplemental files to one MiB", () => {
    expect(
      CreateUploadRequestSchema.safeParse({
        ...audioUpload,
        filename: "release.log",
        mediaType: "text/plain",
        kind: "supplemental",
        byteSize: 1024 * 1024,
      }).success,
    ).toBe(true);
    expect(
      CreateUploadRequestSchema.safeParse({
        ...audioUpload,
        filename: "oversized.log",
        mediaType: "text/plain",
        kind: "supplemental",
        byteSize: 1024 * 1024 + 1,
      }).success,
    ).toBe(false);
  });

  it("rejects CUE bindings on non-audio uploads and without a source", () => {
    const cueBinding = {
      cueSheetSourceFileId,
      cueFileIndex: 0,
      cueFileName: "SIRI-0003.wav",
    };
    expect(
      CreateUploadRequestSchema.safeParse({
        ...audioUpload,
        sourceId: undefined,
        cueBinding,
      }).success,
    ).toBe(false);
    expect(
      CreateUploadRequestSchema.safeParse({
        ...audioUpload,
        kind: "cueSheet",
        cueBinding,
      }).success,
    ).toBe(false);
  });

  it("restricts image metadata and artist header backgrounds to valid image uploads", () => {
    const imageUpload = {
      filename: "cover.jpg",
      mediaType: "image/jpeg",
      byteSize: 42,
      sha256: "a".repeat(64),
      kind: "image" as const,
      imageName: "Front cover",
    };
    expect(
      CreateUploadRequestSchema.safeParse({
        ...imageUpload,
        imageOwner: { type: "artist", id: "0198f4ec-7bb9-7000-8000-000000000020" },
        imageRole: "heroBackground",
      }).success,
    ).toBe(true);
    expect(
      CreateUploadRequestSchema.safeParse({
        ...imageUpload,
        imageOwner: { type: "album", id: "0198f4ec-7bb9-7000-8000-000000000021" },
        imageRole: "heroBackground",
      }).success,
    ).toBe(false);
    expect(
      CreateUploadRequestSchema.safeParse({ ...audioUpload, imageName: "Not an image" }).success,
    ).toBe(false);
  });

  it("keeps branded IDs distinct at runtime through UUIDv7 validation", () => {
    expect(UserIdSchema.safeParse("0198f4ec-7bb9-7000-8000-000000000001").success).toBe(true);
    expect(UserIdSchema.safeParse("legacy-id").success).toBe(false);
  });

  it("rejects an upload with a non-SHA-256 checksum", () => {
    expect(
      CreateUploadRequestSchema.safeParse({
        filename: "song.flac",
        mediaType: "audio/flac; codecs=flac",
        byteSize: 42,
        sha256: "wrong",
        kind: "audio",
      }).success,
    ).toBe(false);
  });

  it("rejects transforms without output artifacts", () => {
    const result = TransformCommandSchema.safeParse({
      schemaVersion: 1,
      idempotencyKey: "a-sufficiently-long-key",
      userId: "0198f4ec-7bb9-7000-8000-000000000001",
      jobId: "0198f4ec-7bb9-7000-8000-000000000002",
      itemId: "0198f4ec-7bb9-7000-8000-000000000003",
      sourceFileId: "0198f4ec-7bb9-7000-8000-000000000004",
      sourceObjectKey: "sources/file",
      expectedSourceSha256: "a".repeat(64),
      artifacts: [],
    });
    expect(result.success).toBe(false);
  });

  it("stores a bounded spatial image palette", () => {
    const image = {
      id: "0198f4ec-7bb9-7000-8000-000000000020",
      name: "Cover artwork",
      owner: { type: "album", id: "0198f4ec-7bb9-7000-8000-000000000022" },
      role: "artwork",
      sourceFileId: "0198f4ec-7bb9-7000-8000-000000000021",
      width: 480,
      height: 480,
      userId: "0198f4ec-7bb9-7000-8000-000000000001",
      revision: 1,
      createdAt: "2026-08-09T00:00:00.000Z",
      updatedAt: "2026-08-09T00:00:00.000Z",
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
    };
    const result = ImageSchema.safeParse(image);
    expect(result.success).toBe(true);
    expect(ImageSchema.safeParse({ ...image, palette: null }).success).toBe(false);
    const { palette: _palette, ...withoutPalette } = image;
    expect(ImageSchema.safeParse(withoutPalette).success).toBe(false);
  });

  it("normalizes legacy millisecond CUE ranges for queued jobs across deploys", () => {
    const command = TransformCommandSchema.parse({
      schemaVersion: 1,
      idempotencyKey: "legacy-cue-command",
      userId: "0198f4ec-7bb9-7000-8000-000000000001",
      jobId: "0198f4ec-7bb9-7000-8000-000000000002",
      itemId: "0198f4ec-7bb9-7000-8000-000000000003",
      sourceFileId: "0198f4ec-7bb9-7000-8000-000000000004",
      sourceObjectKey: "users/user/source.flac",
      expectedSourceSha256: "a".repeat(64),
      artifacts: [
        {
          artifactId: "0198f4ec-7bb9-7000-8000-000000000005",
          variantId: "0198f4ec-7bb9-7000-8000-000000000006",
          destinationObjectKey: "users/user/track.weba",
          spec: {
            kind: "audio",
            format: "opus",
            bitrateKbps: 96,
            qualityTier: "mobile",
            cueRange: { trackNumber: 1, startMs: 1_000, endMs: 2_000 },
          },
        },
      ],
    });
    expect(command.artifacts[0]?.spec).toMatchObject({
      cueRange: {
        startFrame: 75,
        endFrame: 150,
        timeBase: 75,
        prependSilenceFrames: 0,
        appendSilenceFrames: 0,
      },
    });
  });

  it("accepts resumable upload checkpoints with opaque R2 etags", () => {
    expect(
      CheckpointUploadPartsRequestSchema.safeParse({
        uploadId: "opaque-upload-id",
        parts: [{ partNumber: 1, etag: '"opaque-etag"', byteSize: 64 * 1024 * 1024 }],
      }).success,
    ).toBe(true);
    expect(
      CheckpointUploadPartsRequestSchema.safeParse({
        uploadId: "opaque-upload-id",
        parts: [],
      }).success,
    ).toBe(false);
  });

  it("rejects non-JSON-safe revisions", () => {
    const result = OfflineMutationEnvelopeSchema.safeParse({
      mutationId: "0198f4ec-7bb9-7000-8000-000000000001",
      deviceId: "0198f4ec-7bb9-7000-8000-000000000002",
      userId: "0198f4ec-7bb9-7000-8000-000000000003",
      baseRevision: Number.MAX_SAFE_INTEGER + 1,
      createdAt: "2026-07-31T00:00:00.000Z",
      operation: {
        type: "delete",
        entityType: "track",
        entityId: "0198f4ec-7bb9-7000-8000-000000000004",
      },
    });
    expect(result.success).toBe(false);
  });
});
