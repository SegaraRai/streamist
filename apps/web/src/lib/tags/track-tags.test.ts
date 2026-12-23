import type { Track } from "@streamist/client";
import { expect, it } from "vite-plus/test";

import { effectiveTags } from "./track-tags.ts";

const track: Track = {
  id: "t1",
  title: "Track",
  artist: "Artist",
  album: "Album",
  duration: 180,
  accent: "#8093d8",
};
const bgm = { id: "bgm", name: "BGM" };
const live = { id: "live", name: "Live" };
const vocal = { id: "vocal", name: "Vocal" };

it("puts the album's tags before the track's own, and names a shared one once", () => {
  expect(effectiveTags({ ...track, albumTags: [bgm, live], tags: [vocal, live] })).toEqual([
    bgm,
    live,
    vocal,
  ]);
  expect(effectiveTags(track)).toEqual([]);
});
