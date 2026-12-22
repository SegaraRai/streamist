import { tagNameKey } from "../entities.ts";
import {
  collectionSearchText,
  libraryMatcher,
  trackSearchText,
  type SearchedCredit,
} from "../library-query.ts";
import { effectiveTrackTagIds } from "../profiles.ts";
import { releaseYear } from "../release-date.ts";
import type { Credited, LibraryIndex } from "./library-index.ts";

/** Everything in the library that a query matches, or null for a query that asks for nothing. */
export function searchIndex(library: LibraryIndex, query: string) {
  const matches = libraryMatcher(query);
  if (!matches) {
    return null;
  }

  const artists = new Map(library.artists.map((artist) => [artist.id, artist]));
  const albums = new Map(library.albums.map((album) => [album.id, album]));
  const tagKeys = new Map(library.tags.map((tag) => [tag.id, tagNameKey(tag.name)]));
  const namesOf = (tagIds: readonly string[]) =>
    new Set(tagIds.flatMap((id) => tagKeys.get(id) ?? []));
  const withNames = (credits: Credited["credits"]): SearchedCredit[] =>
    credits.map((credit) => ({
      ...credit,
      role: credit.role ?? "primary",
      artistName: artists.get(credit.artistId)?.name ?? credit.artistId,
      aliases: artists.get(credit.artistId)?.aliases,
    }));
  return {
    albums: library.albums.filter((album) =>
      matches(
        () =>
          collectionSearchText({
            title: album.title,
            year: releaseYear(album.releaseDate),
            credits: withNames(album.credits),
          }),
        () => namesOf(album.tagIds),
      ),
    ),
    artists: library.artists.filter((artist) =>
      matches(() =>
        collectionSearchText({
          title: artist.name,
          aliases: artist.aliases,
        }),
      ),
    ),
    playlists: library.playlists.filter((playlist) =>
      matches(() =>
        collectionSearchText({
          title: playlist.title,
        }),
      ),
    ),
    tracks: library.tracks.filter((track) => {
      const album = albums.get(track.albumId);
      return matches(
        () =>
          trackSearchText({
            title: track.title,
            album: album?.title,
            credits: withNames(track.credits),
          }),
        () => namesOf(effectiveTrackTagIds(track, album)),
      );
    }),
  };
}
