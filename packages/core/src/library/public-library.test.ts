import { describe, expect, it } from "vite-plus/test";

import {
  FLAC_MEDIA_TYPE,
  LibrarySnapshotResponseSchema,
  OPUS_WEBM_MEDIA_TYPE,
  PublicAudioVariantSchema,
  PublicLibraryEntitySchema,
  PublicSourceFileSchema,
  PublicTrackSchema,
  hasPlayableAudio,
  pickAudioVariant,
} from "../index.ts";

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
            crc32: 0,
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
      crc32: 0,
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
      crc32: 0,
    });
    expect(JSON.stringify({ source, variant })).not.toMatch(
      /objectKey|sha256|internal-source-id|internal-variant-id|users\/private/u,
    );
    expect(PublicTrackSchema.keyof().options).not.toContain("sourceFileId");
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

  it("picks audio variants by bitrateKbps and falls back to purpose", () => {
    const low = {
      purpose: "stream" as const,
      format: "opus",
      mediaType: OPUS_WEBM_MEDIA_TYPE,
      bitrateKbps: 96,
      path: "/media/audio/low",
    };
    const high = {
      purpose: "download" as const,
      format: "opus",
      mediaType: OPUS_WEBM_MEDIA_TYPE,
      bitrateKbps: 192,
      path: "/media/audio/high",
    };
    const nonStream = {
      purpose: "download" as const,
      format: "flac",
      mediaType: FLAC_MEDIA_TYPE,
      bitrateKbps: 900,
      path: "/media/audio/flac",
    };

    expect(hasPlayableAudio({ variants: [nonStream] })).toBe(false);
    expect(hasPlayableAudio({ variants: [nonStream, low] })).toBe(true);
    expect(pickAudioVariant([nonStream, high, low], "low")).toBe(low);
    expect(pickAudioVariant([nonStream, high, low], "high")).toBe(high);
    expect(pickAudioVariant([nonStream, high, low], "auto")).toBe(low);

    // Without recorded bitrateKbps, falls back to purpose ("stream" for low/auto, "download" for high).
    const legacyStream = { ...low, bitrateKbps: undefined };
    const legacyDownload = { ...high, bitrateKbps: undefined };
    expect(pickAudioVariant([legacyDownload, legacyStream], "low")).toBe(legacyStream);
    expect(pickAudioVariant([legacyDownload, legacyStream], "high")).toBe(legacyDownload);
    expect(pickAudioVariant([legacyDownload, legacyStream], "auto")).toBe(legacyStream);
  });
});
