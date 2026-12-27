import { describe, expect, it } from "vite-plus/test";

import {
  AudioTransformSpecSchema,
  CreateUploadRequestSchema,
  ImageTransformSpecSchema,
  ingestContributors,
  planUploadParts,
} from "./media.ts";

describe("transform limits", () => {
  it("accepts non-preset Opus bitrates within the transcoder range", () => {
    for (const bitrateKbps of [0, 1, 128, 512, 513]) {
      const result = AudioTransformSpecSchema.safeParse({
        kind: "audio",
        format: "opus",
        qualityTier: "high",
        bitrateKbps,
      });
      expect(result.success).toBe(bitrateKbps >= 1 && bitrateKbps <= 512);
    }
  });

  it("accepts non-preset image widths within the transcoder range", () => {
    for (const width of [0, 1, 960, 16384, 16385]) {
      const result = ImageTransformSpecSchema.safeParse({
        kind: "image",
        format: "avif",
        width,
        height: 960,
      });
      expect(result.success).toBe(width >= 1 && width <= 16384);
    }
  });
});

describe("ingest contributors", () => {
  it("maps songwriter to composer with a Songwriter roleLabel", () => {
    expect(ingestContributors({ songwriter: " Writer " })).toEqual([
      { name: "Writer", role: "composer", roleLabel: "Songwriter" },
    ]);
  });

  it("prefers a named composer and lyricist to a songwriter", () => {
    expect(
      ingestContributors({ songwriter: "Writer", composer: "Composer", lyricist: "Lyricist" }),
    ).toEqual([
      { name: "Composer", role: "composer" },
      { name: "Lyricist", role: "lyricist" },
    ]);
    expect(ingestContributors({ songwriter: "Writer", lyricist: "Lyricist" })).toEqual([
      { name: "Lyricist", role: "lyricist" },
    ]);
  });

  it("credits all non-empty names in multi-value contributor fields", () => {
    expect(ingestContributors({ composer: ["A", " "], lyricist: ["B", "C"] })).toEqual([
      { name: "A", role: "composer" },
      { name: "B", role: "lyricist" },
      { name: "C", role: "lyricist" },
    ]);
  });

  it("returns an empty list when all contributor fields are empty", () => {
    expect(ingestContributors({ songwriter: null, composer: " " })).toEqual([]);
  });
});

describe("upload text encodings", () => {
  const upload = (kind: string) => ({
    filename: "disc.cue",
    mediaType: "application/x-cue",
    byteSize: 100,
    sha256: "a".repeat(64),
    crc32: 0,
    kind,
    textEncoding: "shift_jis",
  });

  it("accepts a text encoding for CUE sheets only", () => {
    expect(CreateUploadRequestSchema.safeParse(upload("cueSheet")).success).toBe(true);
    expect(CreateUploadRequestSchema.safeParse(upload("audio")).success).toBe(false);
    expect(
      CreateUploadRequestSchema.safeParse({ ...upload("cueSheet"), textEncoding: "koi8-r" })
        .success,
    ).toBe(false);
  });
});

describe("multipart upload planning", () => {
  it("covers a file exactly without overlap or gaps", () => {
    expect(planUploadParts(25, 10)).toEqual([
      { partNumber: 1, offset: 0, byteSize: 10 },
      { partNumber: 2, offset: 10, byteSize: 10 },
      { partNumber: 3, offset: 20, byteSize: 5 },
    ]);
  });

  it("does not create an empty trailing part for exact multiples", () => {
    expect(planUploadParts(20, 10)).toHaveLength(2);
  });

  it("returns no parts for an empty file", () => {
    expect(planUploadParts(0, 10)).toEqual([]);
  });

  it.each([
    [-1, 10],
    [10.5, 10],
    [10, 0],
    [10, -1],
    [10, 2.5],
  ])("rejects invalid byte and part sizes (%s, %s)", (byteSize, partSize) => {
    expect(() => planUploadParts(byteSize, partSize)).toThrow(RangeError);
  });
});
