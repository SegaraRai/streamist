import { expect, it } from "vite-plus/test";

import {
  collectionFilesPath,
  collectionKey,
  collectionLink,
  collectionPath,
  linkedCollection,
  linkedView,
} from "./collection-ref.ts";
import { detailCollectionTarget } from "./collection-view-transition.ts";

it("builds detail and file-management paths for each collection kind", () => {
  expect(collectionPath({ kind: "album", id: "a1" })).toBe("/albums/a1");
  expect(collectionPath({ kind: "artist", id: "r1" }, "/images")).toBe("/artists/r1/images");
  expect(collectionFilesPath({ kind: "artist", id: "r1" })).toBe("/artists/r1/images");
  expect(collectionFilesPath({ kind: "album", id: "a1" })).toBe("/albums/a1/files");
  expect(collectionPath({ kind: "playlist", id: "a/b c" })).toBe("/playlists/a%2Fb%20c");
});

it("round-trips collection keys through detail page paths", () => {
  for (const kind of ["album", "artist", "playlist"] as const) {
    const ref = { kind, id: "a/b c" };
    expect(detailCollectionTarget(collectionPath(ref))).toBe(collectionKey(ref));
  }
});

it("maps collection paths to their corresponding views", () => {
  const ref = { kind: "playlist", id: "a/b c" } as const;
  expect(linkedView(collectionPath(ref))).toBe("collection:a/b c");
  expect(linkedView(collectionPath(ref, "/images"))).toBe("collection:a/b c");
  expect(linkedView("/albums")).toBeUndefined();
  expect(linkedView("/settings/licenses")).toBeUndefined();
});

it("marks a link so its collection can be read back", () => {
  const link = collectionLink({ href: (path) => `/app${path}` }, { kind: "artist", id: "a:b/c" });
  expect(link.href).toBe("/app/artists/a%3Ab%2Fc");
  expect(linkedCollection(link["data-collection-link"])).toEqual({ kind: "artist", id: "a:b/c" });
  expect(linkedCollection(undefined)).toBeUndefined();
  expect(linkedCollection("playlist:p1")).toBeUndefined();
});
