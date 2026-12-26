import { describe, expect, it } from "vite-plus/test";

import {
  AAC_MP4_MEDIA_TYPE,
  audioMediaTypeForObjectKey,
  extensionForFormat,
  FLAC_MEDIA_TYPE,
  isStreamingMediaType,
  mediaTypeForAudioVariant,
  mediaTypeForFormat,
  OPUS_WEBM_MEDIA_TYPE,
} from "./media-types.ts";

describe("encoded formats", () => {
  it("uses the output container for filenames", () => {
    expect(extensionForFormat("opus")).toBe("weba");
    expect(extensionForFormat("aac")).toBe("m4a");
    expect(extensionForFormat("flac")).toBe("flac");
    expect(extensionForFormat("../")).toBe("bin");
    expect(extensionForFormat("MP3")).toBe("mp3");
  });

  it.each(["avif", "jpeg", "webp", "png"] as const)("maps %s images", (format) => {
    expect(mediaTypeForFormat(format)).toBe(`image/${format}`);
    expect(extensionForFormat(format)).toBe(format);
  });

  it("includes codec parameters for every encoded audio format", () => {
    expect(mediaTypeForFormat("opus")).toBe(OPUS_WEBM_MEDIA_TYPE);
    expect(mediaTypeForFormat("aac")).toBe(AAC_MP4_MEDIA_TYPE);
    expect(mediaTypeForFormat("flac")).toBe(FLAC_MEDIA_TYPE);
  });

  it("recognizes only the current WebM Opus delivery contract", () => {
    expect(audioMediaTypeForObjectKey("users/u/tracks/t/opus-96.weba")).toBe(OPUS_WEBM_MEDIA_TYPE);
    expect(audioMediaTypeForObjectKey("users/u/tracks/t/opus-96.ogg")).toBeUndefined();
    expect(mediaTypeForAudioVariant("aac", "without-extension", "audio/mp4")).toBe(
      AAC_MP4_MEDIA_TYPE,
    );
  });

  it("treats the WebM and MP4 delivery contracts as streamable", () => {
    expect(isStreamingMediaType(OPUS_WEBM_MEDIA_TYPE)).toBe(true);
    expect(isStreamingMediaType(AAC_MP4_MEDIA_TYPE)).toBe(true);
  });
});
