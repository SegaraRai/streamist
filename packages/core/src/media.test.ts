import { describe, expect, it } from "vite-plus/test";

import { AudioTransformSpecSchema, ImageTransformSpecSchema } from "./media.ts";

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
