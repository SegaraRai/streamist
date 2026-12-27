import type { Track } from "@streamist/client";
import { expect, it } from "vite-plus/test";

import { recentTracks } from "./recent-tracks.ts";

const track = (id: string) => ({ id }) as Track;
const library = new Map(["a", "b", "c", "d"].map((id) => [id, track(id)]));
const ids = (tracks: Track[]) => tracks.map(({ id }) => id);

it("places the active player track first ahead of hub history", () => {
  expect(ids(recentTracks(track("c"), ["a", "b"], library, 5))).toEqual(["c", "a", "b"]);
});

it("deduplicates tracks keeping the most recent occurrence", () => {
  expect(ids(recentTracks(track("b"), ["b", "a", "b"], library, 5))).toEqual(["b", "a"]);
});

it("falls back to hub history when no track is loaded in the player", () => {
  expect(ids(recentTracks(null, ["b", "a"], library, 5))).toEqual(["b", "a"]);
});

it("omits tracks absent from the library and enforces the limit", () => {
  expect(ids(recentTracks(null, ["gone", "a", "b", "c"], library, 2))).toEqual(["a", "b"]);
});
