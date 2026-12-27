import { describe, expect, it } from "vite-plus/test";

import { playbackGain, playsInAlbumOrder } from "./loudness.ts";

const loudness = { trackLufs: -8, albumLufs: -11 };
const inAlbum = true;
const mixed = false;
const decibels = (gain: number) => 20 * Math.log10(gain);

describe("playback gain", () => {
  it("attenuates loud tracks to the target loudness", () => {
    expect(decibels(playbackGain(loudness, "track", inAlbum))).toBeCloseTo(-6);
    expect(decibels(playbackGain(loudness, "album", mixed))).toBeCloseTo(-3);
  });

  it("uses album loudness only when playing in album order under auto mode", () => {
    expect(decibels(playbackGain(loudness, "auto", inAlbum))).toBeCloseTo(-3);
    expect(decibels(playbackGain(loudness, "auto", mixed))).toBeCloseTo(-6);
  });

  it("never amplifies a quiet track above unity gain", () => {
    expect(playbackGain({ trackLufs: -20, albumLufs: -20 }, "auto", inAlbum)).toBe(1);
  });

  it("returns unity gain when normalization is off or loudness is unmeasured", () => {
    expect(playbackGain(loudness, "off", inAlbum)).toBe(1);
    expect(playbackGain(undefined, "auto", inAlbum)).toBe(1);
    expect(playbackGain({ trackLufs: null, albumLufs: null }, "auto", inAlbum)).toBe(1);
  });

  it("falls back to track loudness when album loudness is missing", () => {
    expect(
      decibels(playbackGain({ trackLufs: -8, albumLufs: null }, "album", inAlbum)),
    ).toBeCloseTo(-6);
  });
});

describe("album order", () => {
  const album = { kind: "album", id: "a" } as const;
  const inOrder = { shuffled: false, userQueued: false };

  it("returns true for album-ordered contexts", () => {
    expect(playsInAlbumOrder(album, inOrder)).toBe(true);
    expect(playsInAlbumOrder({ kind: "library", id: null }, inOrder)).toBe(true);
    expect(playsInAlbumOrder({ kind: "playlist", id: "p" }, inOrder)).toBe(false);
    expect(playsInAlbumOrder(null, inOrder)).toBe(false);
  });

  it("returns false when shuffled or user-queued", () => {
    expect(playsInAlbumOrder(album, { ...inOrder, shuffled: true })).toBe(false);
    expect(playsInAlbumOrder(album, { ...inOrder, userQueued: true })).toBe(false);
  });
});
