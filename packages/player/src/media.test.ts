import type { Track } from "@streamist/client/library";
import { describe, expect, it } from "vite-plus/test";

import { playbackMedia, playbackSource, type PlaybackMediaOptions } from "./media.ts";

function variant(id: string, purpose: "stream" | "download", bitrateKbps?: number) {
  return {
    id,
    label: id,
    audioUrl: `/media/${id}.webm`,
    format: "Opus",
    purpose,
    mediaType: "audio/webm; codecs=opus",
    byteSize: 100,
    ...(bitrateKbps ? { bitrateKbps } : {}),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

const track = {
  id: "track",
  title: "Title",
  artist: "Artist",
  album: "Album",
  albumId: "album",
  duration: 180,
  accent: "#000",
  variants: [variant("low", "stream", 96), variant("high", "download", 192)],
} satisfies Track;

const options: PlaybackMediaOptions = {
  selectedVariantId: null,
  quality: "low",
  gain: 0.5,
  locale: "en",
};

describe("playback media", () => {
  it("picks the Opus variant for the chosen quality", () => {
    expect(playbackSource(track, options)).toBe("/media/low.webm");
    expect(playbackSource(track, { ...options, quality: "high" })).toBe("/media/high.webm");
  });

  it("prefers a saved file, then a selected variant", () => {
    expect(playbackSource(track, { ...options, offlineUrl: "/offline/track" })).toBe(
      "/offline/track",
    );
    expect(playbackSource(track, { ...options, selectedVariantId: "high" })).toBe(
      "/media/high.webm",
    );
  });

  it("returns metadata and gain for the selected variant", () => {
    expect(playbackMedia(track, options)).toMatchObject({
      source: "/media/low.webm",
      albumId: "album",
      mediaType: "audio/webm; codecs=opus",
      byteSize: 100,
      durationSeconds: 180,
      gain: 0.5,
      locale: "en",
    });
  });

  it("returns undefined when the track has no audio variants", () => {
    expect(playbackMedia({ ...track, variants: [] }, options)).toBeUndefined();
  });
});
