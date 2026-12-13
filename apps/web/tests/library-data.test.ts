import { describe, expect, it } from "vite-plus/test";

import { collectionDetail, collectionsOf } from "../src/lib/library/library-query";
import { collectionDetailPageData, libraryOf } from "../src/lib/library/page-loads";
import { layoutRouteData } from "../src/lib/library/route-data";
import { fixtureLibraryFor } from "../src/lib/profiles/fixtures";

const fixtureData = () =>
  layoutRouteData({
    session: null,
    fixtureProfile: "standard",
    librarySnapshot: { entities: [], revision: 0 },
  });

describe("library page data", () => {
  it("projects fixture libraries without an API snapshot", () => {
    const library = libraryOf(fixtureData());

    expect(library.tracks.length).toBe(fixtureLibraryFor("standard").tracks.length);
    expect(library.tracks.length).toBeGreaterThan(0);
  });

  it("reuses one projection for one snapshot", () => {
    const data = fixtureData();

    expect(libraryOf(data)).toBe(libraryOf({ ...data }));
  });

  it("projects collection details in the collection's intrinsic track order", () => {
    const data = fixtureData();
    const library = libraryOf(data);
    const album = collectionsOf(library, "album")[0];

    expect(album).toBeDefined();
    const detail = collectionDetailPageData(data, album.id).detail;
    expect(detail?.tracks.map(({ id }) => id)).toEqual(album.trackIds);
    expect(collectionDetail(library, "missing")).toBeNull();
  });
});
