import type { PublicLibraryEntity } from "@streamist/core";

import { fixtureLibraryFor } from "#fixtures";
import type { LibrarySnapshot } from "#lib/types.ts";

import { collectionDetail, collectionsOf, imagesFor } from "./library-query";
import { orderCollections, viewLibrary } from "./library-view";
import type { LayoutRouteData } from "./route-data";

// Page data is a pure projection of the app data query. The projection is memoized by the
// snapshot's entity array, which only changes when the query is refreshed.
const projectedLibraries = new WeakMap<PublicLibraryEntity[], LibrarySnapshot>();

export function libraryOf(data: LayoutRouteData): LibrarySnapshot {
  const entities = data.librarySnapshot?.entities ?? [];
  const cached = projectedLibraries.get(entities);
  if (cached) {
    return cached;
  }
  const library =
    import.meta.env.DEV && data.fixtureProfile
      ? (() => {
          const fixture = fixtureLibraryFor(data.fixtureProfile);
          return {
            ...fixture,
            collections: orderCollections(fixture.collections),
          };
        })()
      : viewLibrary(entities);
  projectedLibraries.set(entities, library);
  return library;
}

export function homePageData(data: LayoutRouteData) {
  const library = libraryOf(data);
  return {
    tracks: library.tracks.slice(0, 5),
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      .slice(0, 4),
    counts: {
      tracks: library.tracks.length,
      collections: library.collections.length,
    },
    formattedDate: new Intl.DateTimeFormat(data.session?.user.locale ?? "ja-JP", {
      weekday: "long",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(data.renderedAt)),
  };
}

export function collectionListPageData(
  data: LayoutRouteData,
  kind: "album" | "artist" | "playlist",
) {
  const collections = collectionsOf(libraryOf(data), kind);
  return {
    collections,
    total: collections.length,
  };
}

export function collectionDetailPageData(data: LayoutRouteData, id: string) {
  return {
    detail: collectionDetail(libraryOf(data), id),
  };
}

export function tracksPageData(data: LayoutRouteData) {
  const tracks = libraryOf(data).tracks;
  return {
    tracks,
    total: tracks.length,
  };
}

export function collectionImagesPageData(
  data: LayoutRouteData,
  type: "album" | "artist" | "playlist",
  id: string,
) {
  return {
    collection: collectionDetail(libraryOf(data), id)?.collection ?? null,
    images: imagesFor(data.librarySnapshot?.entities ?? [], {
      type,
      id,
    }),
  };
}
