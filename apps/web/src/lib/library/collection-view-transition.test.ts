import { describe, expect, it } from "vite-plus/test";

import {
  collectionHistoryTransitionTarget,
  detailCollectionTarget,
} from "./collection-view-transition.ts";

describe("collection view transitions", () => {
  it.each([
    ["/albums", "/albums/a1", "album:a1"],
    ["/albums/a1", "/albums", "album:a1"],
    ["/", "/albums/a1", "album:a1"],
    ["/albums/a1", "/", "album:a1"],
    ["/artists", "/artists/r1", "artist:r1"],
    ["/artists/r1", "/artists", "artist:r1"],
    ["/playlists", "/playlists/p1", "playlist:p1"],
    ["/playlists/p1", "/playlists", "playlist:p1"],
  ])("matches %s and %s to %s", (from, to, target) => {
    expect(collectionHistoryTransitionTarget(from, to)).toBe(target);
  });

  it("decodes collection ids", () => {
    expect(detailCollectionTarget("/albums/an%20album")).toBe("album:an album");
  });

  it.each([
    ["/tracks", "/albums/a1"],
    ["/search", "/albums/a1"],
    ["/artists", "/albums/a1"],
    ["/albums/a1", "/artists/r1"],
    ["/albums/%E0%A4%A", "/albums"],
  ])("does not associate unrelated routes %s and %s", (from, to) => {
    expect(collectionHistoryTransitionTarget(from, to)).toBeNull();
  });
});
