import { describe, expect, it } from "vite-plus/test";

import {
  AudioTransformSpecSchema,
  CreateUploadRequestSchema,
  ImageTransformSpecSchema,
  ingestContributors,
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
  it("credits a songwriter as a composer that says so", () => {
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

  it("credits every name a source repeats", () => {
    expect(ingestContributors({ composer: ["A", " "], lyricist: ["B", "C"] })).toEqual([
      { name: "A", role: "composer" },
      { name: "B", role: "lyricist" },
      { name: "C", role: "lyricist" },
    ]);
  });

  it("names nobody when the source names nobody", () => {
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
