import { describe, expect, it } from "vite-plus/test";

import { fixtureEntitiesFor } from "../src/fixtures/entities";
import { fixtureLibraryFor } from "../src/fixtures/profiles";
import { collectionDetail, collectionsOf } from "../src/lib/library/library-query";
import { collectionDetailPageData, libraryOf } from "../src/lib/library/page-loads";
import { layoutRouteData } from "../src/lib/library/route-data";

const fixtureData = () =>
  layoutRouteData({
    session: null,
    librarySnapshot: { entities: fixtureEntitiesFor("standard"), revision: 1 },
  });

describe("library page data", () => {
  it("projects fixture entities through the production library view", () => {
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
