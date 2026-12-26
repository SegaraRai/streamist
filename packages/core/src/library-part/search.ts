import { tagNameKey } from "../library/entities.ts";
import { effectiveTrackTagIds } from "../library/profiles.ts";
import { releaseYear } from "../library/release-date.ts";
import {
  collectionSearchTexts,
  libraryMatcher,
  trackSearchTexts,
  type SearchedCredit,
} from "../library/search.ts";
import { searchReadings, textPreparer, type MatchRank } from "../search/index.ts";
import type { Credited, LibraryIndex } from "./library-index.ts";

/** Something a query found, and how closely it matches. */
export interface Found<T> {
  item: T;
  rank: MatchRank;
}

function found<T>(items: readonly T[], rankOf: (item: T) => MatchRank): Found<T>[] {
  return items.flatMap((item) => {
    const rank = rankOf(item);
    return rank === 0 ? [] : [{ item, rank }];
  });
}

/** Everything in the library that a query matches, or null for a query that asks for nothing. */
export function searchIndex(library: LibraryIndex, query: string) {
  const rankOf = libraryMatcher(query, searchReadings);
  if (!rankOf) {
    return null;
  }

  const prepare = textPreparer();
  const artists = new Map(library.artists.map((artist) => [artist.id, artist]));
  const albums = new Map(library.albums.map((album) => [album.id, album]));
  const tagKeys = new Map(library.tags.map((tag) => [tag.id, tagNameKey(tag.name)]));
  const namesOf = (tagIds: readonly string[]) =>
    new Set(tagIds.flatMap((id) => tagKeys.get(id) ?? []));
  const withNames = (credits: Credited["credits"]): SearchedCredit[] =>
    credits.map((credit) => {
      const artist = artists.get(credit.artistId);
      return {
        ...credit,
        role: credit.role ?? "primary",
        artistName: artist?.name ?? credit.artistId,
        aliases: artist?.aliases,
        sortName: artist?.sortName,
      };
    });
  return {
    albums: found(library.albums, (album) =>
      rankOf(
        () =>
          prepare(
            collectionSearchTexts({
              title: album.title,
              sortTitle: album.sortTitle,
              year: releaseYear(album.releaseDate),
              credits: withNames(album.credits),
            }),
          ),
        () => namesOf(album.tagIds),
      ),
    ),
    artists: found(library.artists, (artist) =>
      rankOf(() =>
        prepare(
          collectionSearchTexts({
            title: artist.name,
            sortName: artist.sortName,
            aliases: artist.aliases,
          }),
        ),
      ),
    ),
    playlists: found(library.playlists, (playlist) =>
      rankOf(() =>
        prepare(
          collectionSearchTexts({
            title: playlist.title,
          }),
        ),
      ),
    ),
    tracks: found(library.tracks, (track) => {
      const album = albums.get(track.albumId);
      return rankOf(
        () =>
          prepare(
            trackSearchTexts({
              title: track.title,
              sortTitle: track.sortTitle,
              album: album?.title,
              credits: withNames(track.credits),
            }),
          ),
        () => namesOf(effectiveTrackTagIds(track, album)),
      );
    }),
  };
}
