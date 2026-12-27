import type { ReleaseDate, Track } from "@streamist/core/library";
import { compareIds } from "@streamist/core/ordering";

import { artistNameKey } from "./artist-names.ts";

/** The artist of an album whose tracks name no album artist and share none of their own. */
export const VARIOUS_ARTISTS = "Various Artists";

export type TaggedTrack = Pick<Track, "id" | "discNumber" | "trackNumber" | "sourceTags">;

export interface AlbumDetails {
  title: string;
  artistNames: readonly string[];
  releaseDate: ReleaseDate | null;
}

/** The value most tracks give, and of those given equally often the one found first. */
function mostCommon<T>(values: readonly T[], key: (value: T) => string): T | undefined {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(key(value), (counts.get(key(value)) ?? 0) + 1);
  }
  const highest = Math.max(0, ...counts.values());
  return values.find((value) => counts.get(key(value)) === highest);
}

function names(
  several: readonly string[] | undefined,
  one: string | undefined,
): readonly string[] | null {
  const found = several ?? (one ? [one] : []);
  return found.length > 0 ? found : null;
}

/**
 * What the tags of an import's tracks say about their album, or what was planned for it where they
 * say nothing. Files finish transcoding in any order, so this depends only on which tracks there
 * are.
 */
export function albumFromTags(
  tracks: readonly TaggedTrack[],
  planned: Pick<AlbumDetails, "title" | "artistNames">,
): AlbumDetails {
  const tags = tracks
    .toSorted(
      (left, right) =>
        left.discNumber - right.discNumber ||
        left.trackNumber - right.trackNumber ||
        compareIds(left.id, right.id),
    )
    .flatMap(({ sourceTags }) => (sourceTags ? [sourceTags] : []));
  const listKey = (list: readonly string[]) => JSON.stringify(list.map(artistNameKey));
  const albumArtists = mostCommon(
    tags.flatMap((tag) => {
      const list = names(tag.albumArtists, tag.albumArtist);
      return list ? [list] : [];
    }),
    listKey,
  );
  const trackArtists = tags.flatMap((tag) => {
    const list = names(tag.artists, tag.artist);
    return list ? [list] : [];
  });
  const shared = trackArtists[0]?.filter((name) =>
    trackArtists.every((list) =>
      list.some((other) => artistNameKey(other) === artistNameKey(name)),
    ),
  );
  return {
    title:
      mostCommon(
        tags.flatMap(({ album }) => (album ? [album] : [])),
        (title) => title,
      ) ?? planned.title,
    artistNames:
      albumArtists ??
      (shared ? (shared.length > 0 ? shared : [VARIOUS_ARTISTS]) : planned.artistNames),
    releaseDate: tags.find(({ releaseDate }) => releaseDate)?.releaseDate ?? null,
  };
}
