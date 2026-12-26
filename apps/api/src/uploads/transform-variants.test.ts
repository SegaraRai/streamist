import { parseCueSheet } from "@streamist/core/cue";
import { TransformSpecSchema } from "@streamist/core/ingest";
import { describe, expect, it } from "vite-plus/test";

import { planImageVariants, planUploadTracks } from "./transform-variants.ts";

describe("upload transform presets", () => {
  it("preserves both audio tiers, object keys and metadata import for loose tracks", () => {
    const [track] = planUploadTracks("user", "song.flac");
    expect(track!.track.title).toBe("song");
    expect(track!.variants.map(({ spec }) => [spec.qualityTier, spec.bitrateKbps])).toEqual([
      ["mobile", 96],
      ["high", 192],
    ]);
    for (const variant of track!.variants) {
      expect(TransformSpecSchema.parse(variant.spec)).toEqual(variant.spec);
      expect(variant.spec.cueRange).toBeNull();
      expect(variant.destinationObjectKey).toBe(
        `users/user/tracks/${track!.id}/opus-${String(variant.spec.bitrateKbps)}.weba`,
      );
    }
  });

  it("keeps each CUE range and its artifact IDs together", () => {
    const cue = parseCueSheet(`FILE "disc.wav" WAVE
  TRACK 01 AUDIO
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    INDEX 01 00:01:00`);
    const tracks = planUploadTracks("user", "disc.wav", cue.files[0], "Artist");
    expect(tracks.map((track) => track.durationMs)).toEqual([1000, 0]);
    expect(new Set(tracks.flatMap((track) => track.artifactIds)).size).toBe(4);
    for (const [index, track] of tracks.entries()) {
      expect(track.artistName).toBe("Artist");
      expect(track.artifactIds).toEqual(track.variants.map((variant) => variant.artifactId));
      for (const { spec } of track.variants) {
        expect(TransformSpecSchema.parse(spec)).toEqual(spec);
        expect(spec.cueRange).toMatchObject({
          trackNumber: index + 1,
          startFrame: index * 75,
          endFrame: index === 0 ? 75 : null,
        });
      }
    }
  });

  it("keeps embedded artwork optional and standalone images required", () => {
    for (const source of ["input", "embedded_artwork"] as const) {
      const variants = planImageVariants("user", "cover", source);
      expect(variants.map(({ spec }) => spec.width)).toEqual([
        80, 160, 320, 640, 960, 1600, 2560, 4096,
      ]);
      for (const { spec, optional, destinationObjectKey } of variants) {
        expect(TransformSpecSchema.parse(spec)).toEqual(spec);
        expect(spec).toMatchObject({
          source,
          format: "avif",
          quality: 80,
          height: spec.width,
          fit: "inside",
        });
        expect(optional).toBe(source === "embedded_artwork");
        expect(destinationObjectKey).toBe(`users/user/images/cover/${String(spec.width)}.avif`);
      }
    }
  });
});
