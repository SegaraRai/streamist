import { describe, expect, it } from "vite-plus/test";

import {
  LibrarySnapshotResponseSchema,
  PublicLibraryEntitySchema,
  PublicAudioVariantSchema,
  PublicSourceFileSchema,
  PublicTrackSchema,
} from "./index.ts";

describe("public library contract", () => {
  it("does not admit internal storage entities into snapshot responses", () => {
    const result = LibrarySnapshotResponseSchema.safeParse({
      ok: true,
      data: {
        revision: 1,
        entities: [
          {
            entityType: "sourceFile",
            id: "019fb612-839d-7704-b54e-e95567e5380e",
            objectKey: "users/private/source.flac",
            sha256: "a".repeat(64),
          },
        ],
      },
    });
    expect(result.success).toBe(false);
    expect(
      PublicLibraryEntitySchema.options.map((option) => option.shape.entityType.value),
    ).toEqual(["artist", "album", "track", "playlist", "image", "tag"]);
  });

  it("exposes media through public paths without keys, checksums, or entity identifiers", () => {
    const source = PublicSourceFileSchema.parse({
      filename: "source.flac",
      kind: "audio",
      mediaType: "audio/flac",
      byteSize: 42,
      downloadPath: "/media/source/opaque",
      createdAt: "2026-07-31T00:00:00.000Z",
      updatedAt: "2026-07-31T00:00:00.000Z",
      id: "internal-source-id",
      objectKey: "users/private/source.flac",
      sha256: "a".repeat(64),
    });
    const variant = PublicAudioVariantSchema.parse({
      purpose: "stream",
      format: "opus",
      mediaType: 'audio/webm; codecs="opus"',
      byteSize: 24,
      durationMs: 1_000,
      path: "/media/audio/opaque",
      createdAt: "2026-07-31T00:00:00.000Z",
      updatedAt: "2026-07-31T00:00:00.000Z",
      id: "internal-variant-id",
      objectKey: "users/private/stream.webm",
      sha256: "b".repeat(64),
    });
    expect(JSON.stringify({ source, variant })).not.toMatch(
      /objectKey|sha256|internal-source-id|internal-variant-id|users\/private/u,
    );
    expect(PublicTrackSchema.keyof().options).not.toContain("sourceFileId");
    expect(PublicTrackSchema.keyof().options).not.toContain("audioVariantIds");
  });

  it("accepts absolute HTTPS media URLs for native snapshots without accepting R2 URLs", () => {
    const base = {
      purpose: "stream" as const,
      format: "opus",
      mediaType: 'audio/webm; codecs="opus"',
      byteSize: 24,
      durationMs: 1_000,
      createdAt: "2026-07-31T00:00:00.000Z",
      updatedAt: "2026-07-31T00:00:00.000Z",
    };

    expect(
      PublicAudioVariantSchema.safeParse({
        ...base,
        path: "https://streamist.example.test/media/audio/opaque",
      }).success,
    ).toBe(true);
    expect(
      PublicAudioVariantSchema.safeParse({
        ...base,
        path: "https://example.r2.cloudflarestorage.com/bucket/stream.webm?X-Amz-Signature=signed",
      }).success,
    ).toBe(false);
    expect(
      PublicAudioVariantSchema.safeParse({
        ...base,
        path: "http://example.com/media",
      }).success,
    ).toBe(false);
    expect(
      PublicAudioVariantSchema.safeParse({
        ...base,
        path: "ftp://example.com/media",
      }).success,
    ).toBe(false);
  });
});
