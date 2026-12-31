import { describe, expect, it } from "vite-plus/test";

import { groupByAlbum, importOfCompanion } from "./album-groups.ts";
import type { AlbumTags } from "./album-tags.ts";

async function group(...files: [name: string, album: string | null, albumArtist?: string][]) {
  const tags = new Map<string, AlbumTags>(
    files.map(([name, album, albumArtist]) => [name, { album, albumArtist: albumArtist ?? null }]),
  );
  const albums = await groupByAlbum(
    files.map(([name]) => ({ name })),
    async ({ name }) => tags.get(name)!,
  );
  return albums.map(({ title, files: grouped }) => [title, grouped.map(({ name }) => name)]);
}

describe("grouping audio by album", () => {
  it("groups by album title in input order, ignoring case, width, and spacing", async () => {
    expect(
      await group(["1", "Songs  One"], ["2", "Two"], ["3", "songs ｏｎｅ"], ["4", "Two"]),
    ).toEqual([
      ["Songs  One", ["1", "3"]],
      ["Two", ["2", "4"]],
    ]);
  });

  it("splits albums with the same title only when album artists differ", async () => {
    expect(await group(["1", "Best", "A"], ["2", "Best", "B"], ["3", "Best"])).toEqual([
      ["Best", ["1"]],
      ["Best", ["2"]],
      ["Best", ["3"]],
    ]);
    expect(await group(["1", "Best"], ["2", "Best", "A"], ["3", "Best", "a"])).toEqual([
      ["Best", ["1", "2", "3"]],
    ]);
  });

  it("keeps files without an album title together", async () => {
    expect(await group(["1", null], ["2", "Songs"], ["3", null, "A"])).toEqual([
      [null, ["1", "3"]],
      ["Songs", ["2"]],
    ]);
  });

  it("skips reading tags for a single file", async () => {
    const read = () => Promise.reject(new Error("unexpected read"));
    expect(await groupByAlbum(["1"], read)).toEqual([{ title: null, files: ["1"] }]);
    expect(await groupByAlbum([], read)).toEqual([]);
  });
});

it("matches a companion file to the import with a CUE sheet or audio file of the same stem", () => {
  const disc = {
    files: [
      { kind: "cueSheet", name: "Disc1.cue" },
      { kind: "audio", name: "CDImage.wav" },
      { kind: "image", name: "cover.jpg" },
    ],
  } as const;
  const loose = { files: [{ kind: "audio", name: "Disc2.wav" }] } as const;
  const match = (name: string) => importOfCompanion([disc, loose], name, (file) => file.name);
  expect(match("disc1.LOG")).toBe(disc);
  expect(match("CDImage.log")).toBe(disc);
  expect(match("Disc2.lrc")).toBe(loose);
  // Only the CUE sheet and audio name an import, not its other files.
  expect(match("cover.pdf")).toBeUndefined();
});
