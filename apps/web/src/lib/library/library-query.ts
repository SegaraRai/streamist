import type { PublicLibraryEntity } from "@streamist/core";

import type { Collection, LibrarySnapshot, Track } from "#lib/types.ts";

type LibraryImage = Extract<PublicLibraryEntity, { entityType: "image" }>;

export function collectionsOf(library: LibrarySnapshot, kind: Collection["kind"]): Collection[] {
  return library.collections.filter((collection) => collection.kind === kind);
}

export function collectionDetail(
  library: LibrarySnapshot,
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

export function imagesFor(
  entities: PublicLibraryEntity[],
  owner: { type: LibraryImage["owner"]["type"]; id: string },
): LibraryImage[] {
  return entities.filter(
    (entity): entity is LibraryImage =>
      entity.entityType === "image" &&
      entity.owner.type === owner.type &&
      entity.owner.id === owner.id,
  );
}
