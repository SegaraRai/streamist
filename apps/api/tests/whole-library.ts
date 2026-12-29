import {
  projectProfileVisibility,
  type Profile,
  type PublicLibraryEntity,
} from "@streamist/core/library";

import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import { profileRules } from "../src/library/profiles.ts";
import { publicLibraryEntities } from "../src/library/public-library.ts";

// Full-library loader used only in tests as a reference for page slices and replicas.

export function wholeLibrary(lib: LibraryDurableObject): PublicLibraryEntity[] {
  return publicLibraryEntities(lib);
}

/** Computes a profile's visible library in memory as a reference for SQL queries. */
export function projectedLibrary(
  lib: LibraryDurableObject,
  profile: Profile,
): PublicLibraryEntity[] {
  const entities = wholeLibrary(lib);
  if (profile.kind === "owner") {
    return entities;
  }
  const tracks = entities.filter((entity) => entity.entityType === "track");
  const albums = entities.filter((entity) => entity.entityType === "album");
  const { visibleTrackIds, visibleAlbumIds, visiblePlaylistIds } = projectProfileVisibility({
    defaultVisibility: profile.defaultVisibility,
    rules: profileRules(lib, profile.id),
    tracks,
    albumIds: albums.map(({ id }) => id),
    albumTagIds: new Map(albums.map((album) => [album.id, album.tagIds])),
    playlistIds: entities.filter((entity) => entity.entityType === "playlist").map(({ id }) => id),
  });
  // Album and artist rows are derived navigation. Do not expose an empty
  // collection after track-level overrides remove its final visible track.
  const visibleArtistIds = new Set<string>();
  for (const track of tracks) {
    if (visibleTrackIds.has(track.id)) {
      for (const credit of track.credits) {
        visibleArtistIds.add(credit.artistId);
      }
    }
  }
  for (const entity of entities) {
    if (entity.entityType === "album" && visibleAlbumIds.has(entity.id)) {
      for (const credit of entity.credits) {
        visibleArtistIds.add(credit.artistId);
      }
    }
  }
  // Include only tags attached to at least one visible entity.
  const visibleTagIds = new Set<string>();
  for (const entity of entities) {
    if (
      (entity.entityType === "track" && visibleTrackIds.has(entity.id)) ||
      (entity.entityType === "album" && visibleAlbumIds.has(entity.id))
    ) {
      for (const tagId of entity.tagIds) {
        visibleTagIds.add(tagId);
      }
    }
  }
  const ownerVisible = (owner: { type: "album" | "artist" | "playlist"; id: string }) =>
    owner.type === "album"
      ? visibleAlbumIds.has(owner.id)
      : owner.type === "artist"
        ? visibleArtistIds.has(owner.id)
        : visiblePlaylistIds.has(owner.id);
  const projected: PublicLibraryEntity[] = [];
  for (const entity of entities) {
    if (entity.entityType === "track" && visibleTrackIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "album" && visibleAlbumIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "artist" && visibleArtistIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "playlist" && visiblePlaylistIds.has(entity.id)) {
      projected.push({
        ...entity,
        entries: entity.entries.filter(({ trackId }) => visibleTrackIds.has(trackId)),
      });
    } else if (entity.entityType === "image" && ownerVisible(entity.owner)) {
      projected.push(entity);
    } else if (entity.entityType === "attachment" && visibleAlbumIds.has(entity.albumId)) {
      projected.push(entity);
    } else if (entity.entityType === "tag" && visibleTagIds.has(entity.id)) {
      projected.push(entity);
    }
  }
  return projected;
}
