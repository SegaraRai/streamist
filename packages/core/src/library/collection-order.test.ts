import { expect, it } from "vite-plus/test";

import { sortAlbums, type SortedAlbum } from "./collection-order.ts";

const album = (id: string, fields: Partial<SortedAlbum>): SortedAlbum => ({
  id,
  title: id,
  artist: "",
  createdAt: "2024-01-01T00:00:00.000Z",
  ...fields,
});
const year = (value: string) => ({ value: `${value}-01-01`, precision: "year" as const });
const ids = (albums: readonly SortedAlbum[]) => albums.map(({ id }) => id);

it("sorts by sort title, reading numbers as numbers and kana alike", () => {
  const albums = [
    album("a", { title: "Volume 10" }),
    album("b", { title: "volume 9" }),
    album("c", { title: "The Best", sortTitle: "Best" }),
    album("d", { title: "さくら" }),
    album("e", { title: "カゼ" }),
  ];
  expect(ids(sortAlbums(albums, "title"))).toEqual(["c", "b", "a", "e", "d"]);
  expect(ids(sortAlbums(albums, "title", true))).toEqual(["d", "e", "a", "b", "c"]);
});

it("lists the latest or the earliest release first, and albums without a date last", () => {
  const albums = [
    album("none", {}),
    album("old", { releaseDate: year("1999") }),
    album("new", { releaseDate: { value: "2020-05-01", precision: "month" } }),
    album("newest", { releaseDate: { value: "2020-05-02", precision: "day" } }),
  ];
  expect(ids(sortAlbums(albums, "released"))).toEqual(["newest", "new", "old", "none"]);
  expect(ids(sortAlbums(albums, "released", true))).toEqual(["old", "new", "newest", "none"]);
});

it("lists the latest album of each artist first, whichever way the artists go", () => {
  const albums = [
    album("b-none", { artist: "B" }),
    album("a-old", { artist: "a", releaseDate: year("2001") }),
    album("b-new", { artist: "b", releaseDate: year("2010") }),
    album("a-new", { artist: "A", releaseDate: year("2005") }),
  ];
  expect(ids(sortAlbums(albums, "artist"))).toEqual(["a-new", "a-old", "b-new", "b-none"]);
  expect(ids(sortAlbums(albums, "artist", true))).toEqual(["b-new", "b-none", "a-new", "a-old"]);
});

it("lists what is left equal newest first", () => {
  const albums = [
    album("1", { title: "Same" }),
    album("2", { title: "same", createdAt: "2024-02-01T00:00:00.000Z" }),
    album("3", { title: "Same" }),
  ];
  expect(ids(sortAlbums(albums, "title"))).toEqual(["2", "3", "1"]);
});
