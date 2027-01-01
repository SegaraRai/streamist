import { describe, expect, it } from "vite-plus/test";

import { CommitUploadSourceRequestSchema } from "../src/api/index.ts";
import {
  CheckpointUploadPartsRequestSchema,
  CreateUploadRequestSchema,
  TransformCommandSchema,
} from "../src/ingest/index.ts";
import { ImageSchema, OfflineMutationEnvelopeSchema } from "../src/library/index.ts";
import { LIMITS } from "../src/limits.ts";
import { UserIdSchema } from "../src/primitives.ts";

describe("wire schemas", () => {
  const sourceId = "0198f4ec-7bb9-7000-8000-000000000010";
  const cueSheetSourceFileId = "0198f4ec-7bb9-7000-8000-000000000011";
  const audioUpload = {
    sourceId,
    filename: "SIRI-0003.flac",
    mediaType: "audio/flac; codecs=flac",
    byteSize: 42,
    sha256: "a".repeat(64),
    crc32: 0,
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

  it("infers upload kind from filename extension or mediaType when omitted", () => {
    const { kind: _, mediaType: __, ...bare } = audioUpload;
    expect(CreateUploadRequestSchema.parse(bare).kind).toBe("audio");
    expect(CreateUploadRequestSchema.parse({ ...bare, filename: "rip.log" }).kind).toBe(
      "supplemental",
    );
    expect(
      CreateUploadRequestSchema.parse({ ...bare, filename: "cover", mediaType: "image/png" }).kind,
    ).toBe("image");
    expect(
      CreateUploadRequestSchema.safeParse({ ...bare, filename: "song.lrc", byteSize: 2 << 20 })
        .success,
    ).toBe(false);
  });

  it("requires a bounded non-empty source file set when committing an upload bundle", () => {
    expect(
      CommitUploadSourceRequestSchema.safeParse({ sourceFileIds: [cueSheetSourceFileId] }).success,
    ).toBe(true);
    expect(CommitUploadSourceRequestSchema.safeParse({ sourceFileIds: [] }).success).toBe(false);
    expect(
      CommitUploadSourceRequestSchema.safeParse({
        sourceFileIds: Array.from({ length: LIMITS.filesPerImport + 1 }, () => sourceId),
      }).success,
    ).toBe(false);
  });

  it("enforces the 200 MiB attachment limit and 1 MiB text file limit", () => {
    const accepts = (filename: string, byteSize: number) =>
      CreateUploadRequestSchema.safeParse({ filename, byteSize }).success;
    for (const [filename, limit] of [
      ["release.log", LIMITS.attachmentBytes],
      ["Booklet.pdf", LIMITS.attachmentBytes],
      ["song.lrc", LIMITS.textFileBytes],
      ["album.cue", LIMITS.textFileBytes],
    ] as const) {
      expect([accepts(filename, limit), accepts(filename, limit + 1)]).toEqual([true, false]);
    }
  });

  it("allows non-audio, non-image files as standalone album attachments outside imports", () => {
    const attach = (filename: string, more: object = {}) =>
      CreateUploadRequestSchema.safeParse({
        filename,
        byteSize: 1,
        attachmentAlbumId: sourceId,
        ...more,
      });
    for (const filename of ["rip.log", "album.cue", "checksums.sfv", "README"]) {
      expect(attach(filename).data?.kind).toBe("supplemental");
    }
    expect(attach("song.flac").success).toBe(false);
    expect(attach("song.flac", { kind: "supplemental" }).success).toBe(false);
    expect(attach("cover.jpg").success).toBe(false);
    expect(attach("rip.log", { sourceId }).success).toBe(false);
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
      crc32: 0,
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
        crc32: 0,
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
