import { expect, it } from "vite-plus/test";

import { formatSourceAudioInfo, formatSourceImageInfo } from "./source-info.ts";

it("formats lossless and lossy audio source info", () => {
  expect(
    formatSourceAudioInfo({
      codec: "flac",
      lossless: true,
      sampleRate: 44_100,
      bitDepth: 16,
      channels: 2,
      bitrateKbps: 920,
    }),
  ).toBe("FLAC · 44.1 kHz · 16-bit · 2ch · 920 kbps");

  expect(
    formatSourceAudioInfo({
      codec: "aac",
      lossless: false,
      sampleRate: 48_000,
      channels: 2,
      bitrateKbps: 256,
    }),
  ).toBe("AAC · 48 kHz · 2ch · 256 kbps");
});

it("formats image source info", () => {
  expect(
    formatSourceImageInfo({
      width: 6000,
      height: 6000,
      format: "png",
      bitDepth: 16,
      colorFormat: "rgba",
      colorSpace: "display-p3",
      hasAlpha: true,
    }),
  ).toBe("PNG · 16-bit · RGBA · Display P3");
});
