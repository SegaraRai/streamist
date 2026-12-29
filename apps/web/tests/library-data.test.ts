import { partOfLibrary } from "@streamist/core/library-part";
import { searchReadings } from "@streamist/core/search";
import { describe, expect, it } from "vite-plus/test";

import { libraryContents } from "#lib/library/library-contents.ts";
import { collectionDetail, collectionsOf } from "#lib/library/library-query.ts";
import { searchContents } from "#lib/library/search-contents.ts";

import { fixtureEntitiesFor } from "../src/fixtures/entities.ts";
import { fixtureLibraryFor } from "../src/fixtures/profiles.ts";

const whole = () => libraryContents(fixtureEntitiesFor("standard"));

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
    const detail = collectionDetail(library, album.id);
    expect(detail?.tracks.map(({ id }) => id)).toEqual(album.trackIds);
    expect(collectionDetail(library, "missing")).toBeNull();
  });

  it("matches the first page of server lists with local list ordering", () => {
    const large = fixtureEntitiesFor("large");
    const albums = collectionsOf(libraryContents(large), "album");
    const { part } = partOfLibrary(large, "albums");
    expect(part.counts.album).toBe(albums.length);
    expect(part.lists).toEqual([
      {
        kinds: ["album"],
        ids: ids(albums).slice(0, 96),
      },
    ]);
  });

  it("returns identical search results in the same order on server and client", () => {
    const large = fixtureEntitiesFor("large");
    const named = large.map((entity, index) => {
      const name = ["雪の音", "ユキ", "ゆ・き", "Snow"][index % 4]!;
      return entity.entityType === "artist"
        ? { ...entity, name }
        : entity.entityType === "track" ||
            entity.entityType === "album" ||
            entity.entityType === "playlist"
          ? { ...entity, title: name }
          : entity;
    });
    const library = libraryContents(large);
    const title = library.tracks.at(-1)!.title;
    const artist = collectionsOf(library, "artist").at(-1)!.title;
    for (const [entities, query] of [
      [named, "ゆき"],
      [large, title],
      [large, artist],
      [large, artist.slice(0, 2).toUpperCase()],
      [large, "a"],
      [large, "nothing at all"],
      [large, "  "],
    ] as const) {
      const expected = searchContents(libraryContents(entities), query, searchReadings);
      const { search, lists } = partOfLibrary(entities, "search", {
        query,
      }).part;
      expect(search?.counts).toEqual(expected.counts);
      expect(lists?.map((list) => list.ids)).toEqual([
        ids(expected.collections).slice(0, 96),
        ids(expected.tracks).slice(0, 96),
      ]);
    }
    const [best] = searchContents(libraryContents(named), "ゆき", searchReadings).collections;
    expect(best?.title).toBe("ユキ");
  });
});
