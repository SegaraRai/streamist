import type { Collection, Track } from "@streamist/client";
import type { Shuffle } from "@streamist/core/library-part";
import { expect, it } from "vite-plus/test";

import { DeviceLibrary } from "./device-library.svelte.ts";
import type { LibraryContents } from "./library-contents.ts";

const credit = (artistId: string) => ({
  artistId,
  artistName: artistId,
  role: "main",
});

const track = (id: string, artistIds: string[] = []) =>
  ({
    id,
    title: id,
    credits: artistIds.map(credit),
  }) as unknown as Track;

const collection = (kind: Collection["kind"], id: string, more: object = {}) =>
  ({
    kind,
    id,
    title: id,
    trackIds: [],
    ...more,
  }) as unknown as Collection;

const contents: LibraryContents = {
  entities: [],
  tracks: [track("t1", ["Aoi", "Aoi"]), track("t2", ["Aoi"]), track("t3")],
  collections: [
    collection("album", "Morning", { trackIds: ["t2", "t1"], credits: [credit("Aoi")] }),
    collection("album", "Evening"),
    collection("album", "Mornings"),
    collection("artist", "Aoi", { aliases: ["Blue"] }),
    collection("artist", "Haru"),
  ],
  tags: [],
  extent: "whole",
};
const library = new DeviceLibrary(() => contents);

const played = async (request: Parameters<DeviceLibrary["trackIds"]>[0]) =>
  (await library.trackIds(request)).map(({ id }) => id);

it("returns track IDs for the library and collections in playback order", async () => {
  expect(await played({ of: "library" })).toEqual(["t1", "t2", "t3"]);
  expect(await played({ of: "album", id: "Morning" })).toEqual(["t2", "t1"]);
  expect(await played({ of: "album", id: "gone" })).toEqual([]);
});

it("lists albums picked at random from those added before a time", () => {
  const album = (id: string, day: number) => ({
    entityType: "album",
    id,
    title: id,
    credits: [],
    createdAt: `2024-01-0${String(day)}T00:00:00.000Z`,
  });
  const entities = [album("Morning", 1), album("Evening", 2), album("Mornings", 3)];
  const picking = new DeviceLibrary(() => ({
    ...contents,
    entities: entities as unknown as LibraryContents["entities"],
  }));
  const listed = (shuffle: Shuffle) => {
    const { state } = picking.collections({ kinds: ["album"], shuffle });
    return state.status === "ready" ? state.value.items.map((item) => item?.id) : [];
  };
  expect(new Set(listed({ seed: "a" }))).toEqual(new Set(["Evening", "Morning", "Mornings"]));
  expect(
    new Set(["a", "b", "c", "d", "e", "f"].map((seed) => listed({ seed }).join())).size,
  ).toBeGreaterThan(1);
  const before = "2024-01-03T00:00:00.000Z";
  expect(new Set(listed({ seed: "a", before }))).toEqual(new Set(["Evening", "Morning"]));
  expect(listed({ seed: "a", before, skipNewest: 1 })).toEqual(["Morning"]);
});

it("lists albums in the chosen order", () => {
  const album = (id: string, sortTitle: string) => ({
    entityType: "album",
    id,
    title: id,
    sortTitle,
    credits: [],
    createdAt: "2024-01-01T00:00:00.000Z",
  });
  const entities = [album("Morning", "3"), album("Evening", "2"), album("Mornings", "1")];
  const { state } = new DeviceLibrary(() => ({
    ...contents,
    entities: entities as unknown as LibraryContents["entities"],
  })).collections({ kinds: ["album"], order: "title" });
  expect(state.status === "ready" && state.value.items.map((item) => item?.id)).toEqual([
    "Mornings",
    "Evening",
    "Morning",
  ]);
});

it("checks whether tracks exist by ID", () => {
  expect(library.track("t1")?.title).toBe("t1");
  expect(library.track("t9")).toBeNull();
  expect(library.has("t9")).toBe(false);
});

it("finds artists by name or alias, counting each album and track once", async () => {
  expect(await library.artistsNamed(["blue", "HARU", "nobody"])).toEqual([
    {
      id: "Aoi",
      title: "Aoi",
      aliases: ["Blue"],
      credits: 3,
    },
    {
      id: "Haru",
      title: "Haru",
      aliases: [],
      credits: 0,
    },
  ]);
});

it("returns merge target candidates ranked by name similarity", async () => {
  const targets = await library.mergeTargets("album", "Morning");
  expect(targets.map(({ id }) => id)).toEqual(["Mornings", "Evening"]);
});
