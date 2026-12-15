import { expect, it } from "vite-plus/test";

import type { Collection, Track } from "#lib/types.ts";

import { offlineTracks } from "./offline-tracks";

const artwork = (id: string) => ({
  src: `/media/image/${id}-large`,
  srcset: `/media/image/${id}-small 96w, /media/image/${id}-large 640w`,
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
    { audioUrl: "/media/audio/other", byteSize: 1 },
    { audioUrl: "/media/audio/1", byteSize: 1234 },
  ] as Track["variants"],
});

it("finds the playback file and every size of the artwork shown with a track", () => {
  const find = offlineTracks({
    tracks: [track("1", "/media/audio/1"), track("silent")],
    collections: [
      collection("album", "album", ["1"]),
      collection("playlist", "playlist", ["1", "1"]),
      collection("artist", "artist", ["1"], false),
      collection("elsewhere", "playlist", ["2"]),
    ],
  });
  expect(find("1")).toEqual({
    id: "1",
    url: "/media/audio/1",
    bytes: 1234,
    images: [
      "/media/image/album-large",
      "/media/image/album-small",
      "/media/image/playlist-large",
      "/media/image/playlist-small",
    ],
  });
  expect(find("silent")).toBeUndefined();
  expect(find("missing")).toBeUndefined();
});
