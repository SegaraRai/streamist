import {
  compareLibraryTracks,
  type LibraryPart,
  type LibraryView,
  type PublicLibraryEntity,
} from "@streamist/core";

import { fixtureLibraryFor } from "#fixtures";
import type { LibrarySnapshot } from "#lib/types.ts";

import { collectionDetail, collectionsOf, imagesFor } from "./library-query";
import { orderCollections, viewLibrary } from "./library-view";
import type { LayoutRouteData } from "./route-data";

// Page data is a pure projection of the app data query. The projection is memoized by the
// snapshot's entity array, which only changes when the query is refreshed.
const projectedLibraries = new WeakMap<PublicLibraryEntity[], LibrarySnapshot>();

/** Collections know how many tracks they have, also where the part leaves those out. */
function withTrackCounts(library: LibrarySnapshot, part: LibraryPart | undefined): LibrarySnapshot {
  return part
    ? {
        ...library,
        collections: library.collections.map((collection) => ({
          ...collection,
          trackCount: part.trackCounts[collection.id],
        })),
      }
    : library;
}

/**
 * How much of what `view` shows is here: all of it, the beginning of it, as the server renders it,
 * or nothing yet, on another page than the server rendered. The whole library follows by itself.
 */
function shownOf(data: LayoutRouteData, view: LibraryView): "all" | "part" | "pending" {
  const part = data.librarySnapshot?.part;
  return !part ? "all" : part.view === view ? "part" : "pending";
}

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
            tracks: fixture.tracks.toSorted(compareLibraryTracks),
            collections: orderCollections(fixture.collections),
          };
        })()
      : withTrackCounts(viewLibrary(entities), data.librarySnapshot?.part);
  projectedLibraries.set(entities, library);
  return library;
}

export function homePageData(data: LayoutRouteData) {
  const library = libraryOf(data);
  const part = data.librarySnapshot?.part;
  return {
    pending: shownOf(data, "home") === "pending",
    tracks: library.tracks.slice(0, 5),
    recentlyAdded: collectionsOf(library, "album")
      .toSorted((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
      // As many as fill a row of the widest screen; the grid shows the ones that fit.
      .slice(0, 16),
    counts: part
      ? {
          tracks: part.counts.track,
          collections: part.counts.album + part.counts.artist + part.counts.playlist,
        }
      : {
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
    pending: shownOf(data, `${kind}s`) === "pending",
    collections,
    total: data.librarySnapshot?.part?.counts[kind] ?? collections.length,
  };
}

export function collectionDetailPageData(data: LayoutRouteData, id: string) {
  const detail = collectionDetail(libraryOf(data), id);
  const total = detail ? (detail.collection.trackCount ?? detail.tracks.length) : 0;
  return {
    pending: shownOf(data, `collection:${id}`) === "pending",
    detail,
    total,
    /** Whether `detail` has every track, so that all of them can be played. */
    complete: total <= (detail?.tracks.length ?? 0),
  };
}

export function tracksPageData(data: LayoutRouteData) {
  const tracks = libraryOf(data).tracks;
  const shown = shownOf(data, "tracks");
  return {
    pending: shown === "pending",
    complete: shown === "all",
    tracks,
    total: data.librarySnapshot?.part?.counts.track ?? tracks.length,
  };
}

export function collectionImagesPageData(
  data: LayoutRouteData,
  type: "album" | "artist" | "playlist",
  id: string,
) {
  return {
    pending: shownOf(data, `collection:${id}`) === "pending",
    collection: collectionDetail(libraryOf(data), id)?.collection ?? null,
    images: imagesFor(data.librarySnapshot?.entities ?? [], {
      type,
      id,
    }),
  };
}
