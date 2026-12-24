import type { Track } from "@streamist/client";
import { describe, expect, it } from "vite-plus/test";

import { playbackMedia, playbackSource, type PlaybackMediaOptions } from "./playback-media.ts";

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
  duration: 180,
  accent: "#000",
  variants: [variant("low", "stream", 96), variant("high", "download", 192)],
} satisfies Track;

const auto: PlaybackMediaOptions = {
  selectedVariantId: null,
  quality: "auto",
  gain: 0.5,
  locale: "en",
};

describe("playback media", () => {
  it("plays the stream variant on auto quality", () => {
    expect(playbackSource(track, auto)).toBe("/media/low.webm");
  });

  it("picks the Opus variant for the chosen quality", () => {
    expect(playbackSource(track, { ...auto, quality: "low" })).toBe("/media/low.webm");
    expect(playbackSource(track, { ...auto, quality: "high" })).toBe("/media/high.webm");
  });

  it("prefers a saved file, then a selected variant", () => {
    expect(playbackSource(track, { ...auto, offlineUrl: "/offline/track" })).toBe("/offline/track");
    expect(playbackSource(track, { ...auto, quality: "low", selectedVariantId: "high" })).toBe(
      "/media/high.webm",
    );
  });

  it("describes the variant it plays", () => {
    expect(playbackMedia(track, { ...auto, quality: "low" })).toMatchObject({
      source: "/media/low.webm",
      mediaType: "audio/webm; codecs=opus",
      byteSize: 100,
      durationSeconds: 180,
      gain: 0.5,
      locale: "en",
    });
  });

  it("has nothing to play without audio", () => {
    expect(playbackMedia({ ...track, variants: [] }, auto)).toBeUndefined();
  });
});
