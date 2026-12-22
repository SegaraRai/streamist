import { partOfLibrary, type LibraryView } from "@streamist/core";
import { describe, expect, it } from "vite-plus/test";

import { fixtureEntitiesFor } from "../src/fixtures/entities";
import { fixtureLibraryFor } from "../src/fixtures/profiles";
import { NO_LIBRARY, libraryContents, shownOf } from "../src/lib/library/library-contents";
import { collectionDetail, collectionsOf } from "../src/lib/library/library-query";
import {
  collectionDetailPageData,
  collectionListPageData,
  searchPageData,
} from "../src/lib/library/page-loads";

const whole = () => libraryContents(fixtureEntitiesFor("standard"));

/** What the page showing `view` of the large fixture library comes with. */
function rendered(view: LibraryView, query?: string) {
  const { entities, part } = partOfLibrary(fixtureEntitiesFor("large"), view, { query });
  return libraryContents(entities, part);
}

const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);

describe("library page data", () => {
  it("projects fixture entities through the production library view", () => {
    const library = whole();

    expect(library.tracks.length).toBe(fixtureLibraryFor("standard").tracks.length);
    expect(library.tracks.length).toBeGreaterThan(0);
  });

  it("projects collection details in the collection's intrinsic track order", () => {
    const library = whole();
    const album = collectionsOf(library, "album")[0];

    expect(album).toBeDefined();
    const detail = collectionDetailPageData(library, album.id).detail;
    expect(detail?.tracks.map(({ id }) => id)).toEqual(album.trackIds);
    expect(collectionDetail(library, "missing")).toBeNull();
  });

  it("tells what is not here yet from what the library lacks", () => {
    expect(shownOf(NO_LIBRARY, "settings")).toBe("pending");
    expect(shownOf(whole(), "settings")).toBe("all");
    const albums = rendered("albums");
    expect(shownOf(albums, "albums")).toBe("part");
    expect(shownOf(albums, "settings")).toBe("pending");
    expect(collectionListPageData(albums, "album").total).toBe(
      collectionsOf(libraryContents(fixtureEntitiesFor("large")), "album").length,
    );
  });

  it("finds on the server what the whole library finds, in the same order", () => {
    const library = libraryContents(fixtureEntitiesFor("large"));
    const title = library.tracks.at(-1)!.title;
    const artist = collectionsOf(library, "artist").at(-1)!.title;
    for (const query of [title, artist, artist.slice(0, 2).toUpperCase(), "a", "nothing at all"]) {
      const expected = searchPageData(library, query)!;
      const found = searchPageData(rendered("search", query), query)!;
      expect(found.pending).toBe(false);
      expect(found.total).toBe(expected.total);
      expect(ids(found.tracks)).toEqual(ids(expected.tracks).slice(0, 96));
      expect(ids(found.collections)).toEqual(ids(expected.collections).slice(0, 96));
    }
    expect(searchPageData(rendered("search", title), "another")?.pending).toBe(true);
    expect(searchPageData(library, "  ")).toBeNull();
  });
});
