import type { PublicLibraryEntity } from "@streamist/core/library";

/**
 * Picks what shows the tracks that `isSaved` names, out of entities that hold more: the tracks, their
 * albums, the artists and tags of both, and playlists with only these of their entries.
 */
export function savedEntities(
  entities: readonly PublicLibraryEntity[],
  isSaved: (trackId: string) => boolean,
): PublicLibraryEntity[] {
  const tracks = entities.filter((entity) => entity.entityType === "track" && isSaved(entity.id));
  const albumIds = new Set(
    tracks.flatMap((track) => (track.entityType === "track" ? [track.albumId as string] : [])),
  );
  const kept = new Set<string>([...tracks.map(({ id }) => id), ...albumIds]);
  for (const entity of entities) {
    if ((entity.entityType === "track" || entity.entityType === "album") && kept.has(entity.id)) {
      for (const id of [...entity.credits.map(({ artistId }) => artistId), ...entity.tagIds]) {
        kept.add(id);
      }
    }
  }

  return entities.flatMap((entity): PublicLibraryEntity[] => {
    if (entity.entityType !== "playlist") {
      return kept.has(entity.id) ? [entity] : [];
    }
    const entries = entity.entries.filter(({ trackId }) => kept.has(trackId));
    return entries.length
      ? [
          {
            ...entity,
            entries,
          },
        ]
      : [];
  });
}
