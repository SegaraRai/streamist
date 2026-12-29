import { z } from "zod";

import { contextTracksOf, libraryIndexOf } from "../library-part/library-index.ts";
import { searchIndex } from "../library-part/search.ts";
import type { PublicLibraryEntity } from "../library/public-library.ts";
import { compareLibraryTracks } from "../library/track-order.ts";
import { LIMITS } from "../limits.ts";
import type { TrackId } from "../primitives.ts";
import { MATCH_RANKS } from "../search/index.ts";
import { contextStartTime, referencedContextTrackIds } from "./shared-queue.ts";

/**
 * Request for the ordered track IDs of a playback source: the full library, a collection, or a
 * search query.
 */
export const TrackIdsRequestSchema = z.discriminatedUnion("of", [
  z.object({
    of: z.literal("library"),
    /** Excludes tracks added after this timestamp, matching queue snapshot semantics; omitted by default. */
    startedAt: z.iso.datetime().optional(),
  }),
  z.object({
    of: z.literal("artist"),
    id: z.uuid(),
    startedAt: z.iso.datetime().optional(),
  }),
  z.object({
    of: z.enum(["album", "playlist"]),
    id: z.uuid(),
  }),
  z.object({
    of: z.literal("search"),
    q: z.string().max(512),
  }),
]);

export type TrackIdsRequest = z.infer<typeof TrackIdsRequestSchema>;

/** UUIDs in base64, 16 bytes each, as there may be a hundred thousand. */
export function packIds(ids: readonly string[]): string {
  let packed = "";
  // Encode in multiples of 3 bytes so base64 chunks can be concatenated without intermediate padding.
  const step = 3 * 256;
  for (let start = 0; start < ids.length; start += step) {
    const hex = ids
      .slice(start, start + step)
      .join("")
      .replaceAll("-", "");
    let bytes = "";
    for (let at = 0; at < hex.length; at += 2) {
      bytes += String.fromCharCode(Number.parseInt(hex.slice(at, at + 2), 16));
    }
    packed += btoa(bytes);
  }
  return packed;
}

export function unpackIds(packed: string): string[] {
  const bytes = atob(packed);
  const hexOf = (from: number, to: number) => {
    let hex = "";
    for (let at = from; at < to; at += 1) {
      hex += bytes.charCodeAt(at).toString(16).padStart(2, "0");
    }
    return hex;
  };
  return Array.from({ length: Math.floor(bytes.length / 16) }, (_, index) => {
    const at = index * 16;
    return [
      hexOf(at, at + 4),
      hexOf(at + 4, at + 6),
      hexOf(at + 6, at + 8),
      hexOf(at + 8, at + 10),
      hexOf(at + 10, at + 16),
    ].join("-");
  });
}

/** Resolves a `TrackIdsRequest` against an in-memory library. */
export function trackIdsOfLibrary(
  entities: readonly PublicLibraryEntity[],
  request: TrackIdsRequest,
): { startedAt: string; ids: TrackId[] } {
  const library = libraryIndexOf(entities);
  const tracks = contextTracksOf(library);
  const startedAt = ("startedAt" in request && request.startedAt) || contextStartTime(tracks);
  const idsOf = (items: readonly { id: string }[]) =>
    items.slice(0, LIMITS.playlistTracks).map(({ id }) => id as TrackId);
  switch (request.of) {
    case "library":
    case "artist":
      return {
        startedAt,
        ids: referencedContextTrackIds(
          tracks,
          { kind: request.of, id: request.of === "artist" ? request.id : null },
          startedAt,
        ),
      };
    case "album":
      return {
        startedAt,
        ids: idsOf(
          library.tracks
            .filter(({ albumId }) => albumId === request.id)
            .toSorted(compareLibraryTracks),
        ),
      };
    case "playlist": {
      const held = new Set(tracks.map(({ id }) => id));
      const entries = library.playlists.find(({ id }) => id === request.id)?.entries ?? [];
      return {
        startedAt,
        ids: idsOf(entries.flatMap(({ trackId }) => (held.has(trackId) ? [{ id: trackId }] : []))),
      };
    }
    default: {
      const found = searchIndex(library, request.q)?.tracks ?? [];
      return {
        startedAt,
        ids: idsOf(
          MATCH_RANKS.flatMap((rank) =>
            found
              .flatMap((match) => (match.rank === rank ? [match.item] : []))
              .toSorted(compareLibraryTracks),
          ),
        ),
      };
    }
  }
}
