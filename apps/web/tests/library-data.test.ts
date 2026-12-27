import { partOfLibrary, type LibraryView } from "@streamist/core/library-part";
import { searchReadings } from "@streamist/core/search";
import { describe, expect, it } from "vite-plus/test";

import { NO_LIBRARY, libraryContents, shownOf } from "#lib/library/library-contents.ts";
import { collectionDetail, collectionsOf } from "#lib/library/library-query.ts";
import {
  collectionDetailPageData,
  collectionListPageData,
  searchPageData,
} from "#lib/library/page-loads.ts";

import { fixtureEntitiesFor } from "../src/fixtures/entities.ts";
import { fixtureLibraryFor } from "../src/fixtures/profiles.ts";

const whole = () => libraryContents(fixtureEntitiesFor("standard"));

/** Builds partial `LibraryContents` for a given `view` of the large fixture library. */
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
    const album = collectionsOf(library, "album")[0]!;

    expect(album).toBeDefined();
    const detail = collectionDetailPageData(library, album.id).detail;
    expect(detail?.tracks.map(({ id }) => id)).toEqual(album.trackIds);
    expect(collectionDetail(library, "missing")).toBeNull();
  });

  it("distinguishes pending, partial, and complete library views", () => {
    expect(shownOf(NO_LIBRARY, "settings")).toBe("pending");
    expect(shownOf(whole(), "settings")).toBe("all");
    const albums = rendered("albums");
    expect(shownOf(albums, "albums")).toBe("part");
    expect(shownOf(albums, "settings")).toBe("pending");
    expect(collectionListPageData(albums, "album").total).toBe(
      collectionsOf(libraryContents(fixtureEntitiesFor("large")), "album").length,
    );
  });

  it("ranks closest search matches first identically in partial SSR and full library search", () => {
    const entities = fixtureEntitiesFor("large").map((entity, index) => {
      const name = ["雪の音", "ユキ", "ゆ・き", "Snow"][index % 4]!;
      return entity.entityType === "artist"
        ? { ...entity, name }
        : entity.entityType === "track" ||
            entity.entityType === "album" ||
            entity.entityType === "playlist"
          ? { ...entity, title: name }
          : entity;
    });
    const expected = searchPageData(libraryContents(entities), "ゆき", searchReadings)!;
    const answer = partOfLibrary(entities, "search", {
      query: "ゆき",
    });
    const found = searchPageData(
      libraryContents(answer.entities, answer.part),
      "ゆき",
      searchReadings,
    )!;
    const ranks = expected.collections.map(({ title }) => ["ユキ", "ゆ・き"].indexOf(title));
    expect(ranks[0]).toBe(0);
    expect(expected.collections.at(-1)!.title).not.toBe("ユキ");
    expect(found.counts).toEqual(expected.counts);
    expect(ids(found.tracks)).toEqual(ids(expected.tracks).slice(0, 96));
    expect(ids(found.collections)).toEqual(ids(expected.collections).slice(0, 96));
  });

  it("returns the same search results and order for partial SSR and full library search", () => {
    const library = libraryContents(fixtureEntitiesFor("large"));
    const title = library.tracks.at(-1)!.title;
    const artist = collectionsOf(library, "artist").at(-1)!.title;
    for (const query of [title, artist, artist.slice(0, 2).toUpperCase(), "a", "nothing at all"]) {
      const expected = searchPageData(library, query, searchReadings)!;
      const found = searchPageData(rendered("search", query), query, searchReadings)!;
      expect(found.pending).toBe(false);
      expect(found.counts).toEqual(expected.counts);
      expect(ids(found.tracks)).toEqual(ids(expected.tracks).slice(0, 96));
      expect(ids(found.collections)).toEqual(ids(expected.collections).slice(0, 96));
    }
    expect(searchPageData(rendered("search", title), "another", searchReadings)?.pending).toBe(
      true,
    );
    expect(searchPageData(library, "  ", searchReadings)).toBeNull();
  });
});
