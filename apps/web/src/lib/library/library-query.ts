import type { Collection, LibrarySnapshot, Track } from "@streamist/client";

/** Projected library lists rendered by the UI. */
export type LibraryLists = Pick<LibrarySnapshot, "tracks" | "collections" | "tags">;

export function collectionsOf(library: LibraryLists, kind: Collection["kind"]): Collection[] {
  return library.collections.filter((collection) => collection.kind === kind);
}

export function collectionDetail(
  library: LibraryLists,
  id: string,
): {
  collection: Collection;
  tracks: Track[];
  entryIds?: string[];
} | null {
  const collection = library.collections.find((candidate) => candidate.id === id);
  if (!collection) {
    return null;
  }
  const tracksById = new Map(library.tracks.map((track) => [track.id, track]));
  if (collection.entries) {
    const shown = collection.entries.flatMap((entry) => {
      const track = tracksById.get(entry.trackId);
      return track ? [{ entryId: entry.id, track }] : [];
    });
    return {
      collection,
      tracks: shown.map(({ track }) => track),
      entryIds: shown.map(({ entryId }) => entryId),
    };
  }
  return {
    collection,
    tracks: collection.trackIds.flatMap((trackId) => {
      const track = tracksById.get(trackId);
      return track ? [track] : [];
    }),
  };
}
