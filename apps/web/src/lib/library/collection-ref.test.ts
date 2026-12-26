import { expect, it } from "vite-plus/test";

import { collectionFilesPath, collectionKey, collectionPath } from "./collection-ref.ts";
import { detailCollectionTarget } from "./collection-view-transition.ts";

it("names the pages of each kind of collection", () => {
  expect(collectionPath({ kind: "album", id: "a1" })).toBe("/albums/a1");
  expect(collectionPath({ kind: "artist", id: "r1" }, "/images")).toBe("/artists/r1/images");
  expect(collectionFilesPath({ kind: "artist", id: "r1" })).toBe("/artists/r1/images");
  expect(collectionFilesPath({ kind: "album", id: "a1" })).toBe("/albums/a1/files");
  expect(collectionPath({ kind: "playlist", id: "a/b c" })).toBe("/playlists/a%2Fb%20c");
});

it("finds the key of a collection again from its path", () => {
  for (const kind of ["album", "artist", "playlist"] as const) {
    const ref = { kind, id: "a/b c" };
    expect(detailCollectionTarget(collectionPath(ref))).toBe(collectionKey(ref));
  }
});
