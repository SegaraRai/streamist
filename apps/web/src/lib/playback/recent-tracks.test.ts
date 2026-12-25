import type { Track } from "@streamist/client";
import { expect, it } from "vite-plus/test";

import { recentTracks } from "./recent-tracks.ts";

const track = (id: string) => ({ id }) as Track;
const library = new Map(["a", "b", "c", "d"].map((id) => [id, track(id)]));
const ids = (tracks: Track[]) => tracks.map(({ id }) => id);

it("starts with the track of the player, whatever the hub heard last", () => {
  expect(ids(recentTracks(track("c"), ["a", "b"], library, 5))).toEqual(["c", "a", "b"]);
});

it("lists a track once, where it played last", () => {
  expect(ids(recentTracks(track("b"), ["b", "a", "b"], library, 5))).toEqual(["b", "a"]);
});

it("shows the history when nothing is in the player", () => {
  expect(ids(recentTracks(null, ["b", "a"], library, 5))).toEqual(["b", "a"]);
});

it("leaves out tracks that the library does not have, and keeps to the limit", () => {
  expect(ids(recentTracks(null, ["gone", "a", "b", "c"], library, 2))).toEqual(["a", "b"]);
});
