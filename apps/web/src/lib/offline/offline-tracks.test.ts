import { expect, it } from "vite-plus/test";

import type { Collection, Track } from "#lib/types.ts";

import { cappedArtworkSrcset, offlineTracks } from "./offline-tracks";

const artwork = (id: string) => ({
  src: `/media/image/${id}-640`,
  srcset: `/media/image/${id}-96 96w, /media/image/${id}-640 640w, /media/image/${id}-1600 1600w, /media/image/${id}-4096 4096w`,
  width: 640,
  palette: {} as never,
});
const collection = (id: string, kind: Collection["kind"], trackIds: string[], cover = true) => ({
  id,
  kind,
  title: id,
  accent: "#000",
  trackIds,
  ...(cover ? { artwork: artwork(id) } : {}),
});
const track = (id: string, audioUrl?: string): Track => ({
  id,
  title: id,
  artist: "",
  album: "",
  duration: 1,
  accent: "#000",
  ...(audioUrl ? { audioUrl } : {}),
  variants: [
    {
      audioUrl: "/media/audio/1-low",
      byteSize: 1234,
      purpose: "stream",
      format: "opus",
      mediaType: "audio/webm; codecs=opus",
    },
    {
      audioUrl: "/media/audio/1-high",
      byteSize: 2468,
      purpose: "download",
      format: "opus",
      mediaType: "audio/webm; codecs=opus",
    },
  ] as Track["variants"],
});

it("selects offline audio quality and caps artwork sizes to the chosen max width", () => {
  const library = {
    tracks: [track("1", "/media/audio/1-low"), track("silent")],
    collections: [
      collection("album", "album", ["1"]),
      collection("playlist", "playlist", ["1", "1"]),
      collection("artist", "artist", ["1"], false),
      collection("elsewhere", "playlist", ["2"]),
    ],
  };

  const standard = offlineTracks(library, { audioQuality: "low", imageMaxWidth: 960 });
  expect(standard("1")).toEqual({
    id: "1",
    url: "/media/audio/1-low",
    bytes: 1234,
    images: [
      "/media/image/album-640",
      "/media/image/album-96",
      "/media/image/playlist-640",
      "/media/image/playlist-96",
    ],
  });
  expect(standard("missing")).toBeUndefined();

  const high = offlineTracks(library, { audioQuality: "high", imageMaxWidth: 1600 });
  expect(high("1")).toEqual({
    id: "1",
    url: "/media/audio/1-high",
    bytes: 2468,
    images: [
      "/media/image/album-1600",
      "/media/image/album-640",
      "/media/image/album-96",
      "/media/image/playlist-1600",
      "/media/image/playlist-640",
      "/media/image/playlist-96",
    ],
  });
});

it("caps responsive srcset to the offline maximum width", () => {
  expect(cappedArtworkSrcset("/a-80 80w, /a-640 640w, /a-1600 1600w, /a-4096 4096w", 960)).toBe(
    "/a-80 80w, /a-640 640w",
  );
  expect(cappedArtworkSrcset("/a-1600 1600w, /a-4096 4096w", 640)).toBe("/a-1600 1600w");
});
