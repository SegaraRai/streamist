import type { ArtworkSource, Collection, Track } from "@streamist/client";
import { artworkSrcset } from "@streamist/core/library";
import { expect, it } from "vite-plus/test";

import { offlineTracks } from "./offline-tracks.ts";

const artwork = (id: string): ArtworkSource => ({
  id: `img-${id}`,
  width: 4096,
  height: 4096,
  sources: [
    { src: `/media/image/${id}-96`, width: 96, height: 96 },
    { src: `/media/image/${id}-640`, width: 640, height: 640 },
    { src: `/media/image/${id}-1600`, width: 1600, height: 1600 },
    { src: `/media/image/${id}-4096`, width: 4096, height: 4096 },
  ],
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
const track = (id: string, withVariants = true): Track => ({
  id,
  title: id,
  artist: "",
  album: "",
  duration: 1,
  accent: "#000",
  variants: withVariants
    ? ([
        {
          id: `${id}-low`,
          audioUrl: "/media/audio/1-low",
          byteSize: 1234,
          purpose: "stream",
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          bitrateKbps: 96,
        },
        {
          id: `${id}-high`,
          audioUrl: "/media/audio/1-high",
          byteSize: 2468,
          purpose: "download",
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          bitrateKbps: 192,
        },
      ] as Track["variants"])
    : [],
});

it("selects offline audio quality and caps artwork sizes to the chosen max width", () => {
  const library = {
    tracks: [track("1"), track("silent", false)],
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
  expect(
    artworkSrcset(
      [
        { src: "/a-80", width: 80 },
        { src: "/a-640", width: 640 },
        { src: "/a-1600", width: 1600 },
        { src: "/a-4096", width: 4096 },
      ],
      960,
    ),
  ).toBe("/a-80 80w, /a-640 640w");
  expect(
    artworkSrcset(
      [
        { src: "/a-1600", width: 1600 },
        { src: "/a-4096", width: 4096 },
      ],
      640,
    ),
  ).toBe("/a-1600 1600w");
});
