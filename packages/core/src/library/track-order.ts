import { compareIds } from "../ordering.ts";
import { isPerformingCredit, type CreditRole } from "./credits.ts";

/** Minimal track fields required to determine playback context membership and sort order. */
export interface ContextTrack {
  readonly id: string;
  readonly albumId?: string | undefined;
  readonly discNumber?: number | undefined;
  readonly trackNumber?: number | undefined;
  readonly createdAt?: string | undefined;
  readonly credits?:
    | readonly {
        readonly artistId: string;
        readonly role?: CreditRole | undefined;
      }[]
    | undefined;
  /** Primary artists of the track's album, so playing an artist includes their albums' tracks. */
  readonly albumPrimaryArtistIds?: readonly string[] | undefined;
}

/** Returns true if playing `artistId` includes `track` (as a primary album artist or performing credit). */
export function isArtistPlayableTrack(track: ContextTrack, artistId: string): boolean {
  return (
    (track.albumPrimaryArtistIds ?? []).includes(artistId) ||
    (track.credits ?? []).some(
      (credit) =>
        credit.artistId === artistId &&
        (credit.role === undefined ||
          isPerformingCredit({
            role: credit.role,
          })),
    )
  );
}

/**
 * The library's track order: by album, disc and track, then id. It is total and independent of
 * locale, so every device puts a referenced context in the same order.
 */
export function compareLibraryTracks(left: ContextTrack, right: ContextTrack): number {
  return (
    compareIds(left.albumId ?? "", right.albumId ?? "") ||
    (left.discNumber ?? 0) - (right.discNumber ?? 0) ||
    (left.trackNumber ?? 0) - (right.trackNumber ?? 0) ||
    compareIds(left.id, right.id)
  );
}
