import { describe, expect, it } from "vite-plus/test";

import { playbackGain, playsInAlbumOrder } from "./loudness.ts";

const loudness = { trackLufs: -8, albumLufs: -11 };
const inAlbum = true;
const mixed = false;
const decibels = (gain: number) => 20 * Math.log10(gain);

describe("playback gain", () => {
  it("turns a track down to the target", () => {
    expect(decibels(playbackGain(loudness, "track", inAlbum))).toBeCloseTo(-6);
    expect(decibels(playbackGain(loudness, "album", mixed))).toBeCloseTo(-3);
  });

  it("follows the album only while it plays in order, on auto", () => {
    expect(decibels(playbackGain(loudness, "auto", inAlbum))).toBeCloseTo(-3);
    expect(decibels(playbackGain(loudness, "auto", mixed))).toBeCloseTo(-6);
  });

  it("never turns a quiet track up", () => {
    expect(playbackGain({ trackLufs: -20, albumLufs: -20 }, "auto", inAlbum)).toBe(1);
  });

  it("leaves the volume alone when off or not measured", () => {
    expect(playbackGain(loudness, "off", inAlbum)).toBe(1);
    expect(playbackGain(undefined, "auto", inAlbum)).toBe(1);
    expect(playbackGain({ trackLufs: null, albumLufs: null }, "auto", inAlbum)).toBe(1);
  });

  it("takes the track's loudness where the album has none", () => {
    expect(
      decibels(playbackGain({ trackLufs: -8, albumLufs: null }, "album", inAlbum)),
    ).toBeCloseTo(-6);
  });
});

describe("album order", () => {
  const album = { kind: "album", id: "a" } as const;
  const inOrder = { shuffled: false, userQueued: false };

  it("holds for contexts that go through albums", () => {
    expect(playsInAlbumOrder(album, inOrder)).toBe(true);
    expect(playsInAlbumOrder({ kind: "library", id: null }, inOrder)).toBe(true);
    expect(playsInAlbumOrder({ kind: "playlist", id: "p" }, inOrder)).toBe(false);
    expect(playsInAlbumOrder(null, inOrder)).toBe(false);
  });

  it("ends with shuffle and for tracks the listener queued", () => {
    expect(playsInAlbumOrder(album, { ...inOrder, shuffled: true })).toBe(false);
    expect(playsInAlbumOrder(album, { ...inOrder, userQueued: true })).toBe(false);
  });
});
