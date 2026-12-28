import {
  textMatcher,
  type MatchRank,
  type SearchReadings,
  type SearchTexts,
} from "../search/index.ts";
import { formatArtistCredits, type CreditRole } from "./credits.ts";
import { tagNameKey } from "./entities.ts";
import type { PublicLibraryEntity } from "./public-library.ts";

/** Maximum character length for search queries accepted by the server and agent tools. */
export const SEARCH_QUERY_MAX_LENGTH = 512;

export type LibrarySearchKind = "artist" | "album" | "playlist" | "track";

interface LibraryQuery {
  /** The query without its tag filters. */
  text: string;
  /** Normalized names of tags a result must have. */
  includeTags: string[];
  /** Normalized names of tags a result must not have. */
  excludeTags: string[];
}

/**
 * Splits `tag:name`, `tag:"two words"` and `-tag:name` filters from the free text of a query.
 * Tag names are compared with {@link tagNameKey}.
 */
export function parseLibraryQuery(query: string): LibraryQuery {
  const includeTags: string[] = [];
  const excludeTags: string[] = [];
  const text = query
    .replace(
      /(^|\s)(-?)tag:(?:"([^"]*)"|(\S+))/giu,
      (_match, space: string, negated, quoted, bare) => {
        const name = tagNameKey((quoted as string | undefined) ?? (bare as string));
        if (name) {
          (negated ? excludeTags : includeTags).push(name);
        }
        return space;
      },
    )
    .replace(/\s+/gu, " ")
    .trim();
  return {
    text,
    includeTags,
    excludeTags,
  };
}

/** Whether a set of tag names satisfies the tag filters of a query. */
function matchesTagFilters(
  query: Pick<LibraryQuery, "includeTags" | "excludeTags">,
  tagNames: ReadonlySet<string>,
): boolean {
  return (
    query.includeTags.every((name) => tagNames.has(name)) &&
    !query.excludeTags.some((name) => tagNames.has(name))
  );
}

/** Denormalized artist credit fields indexed for library search. */
export interface SearchedCredit {
  artistName: string;
  aliases?: readonly string[] | undefined;
  sortName?: string | null | undefined;
  creditedAs?: string | null | undefined;
  leadingJoin?: string | null | undefined;
  role: CreditRole;
}

const creditNames = (credits: readonly SearchedCredit[]) =>
  credits.flatMap(({ artistName, creditedAs, aliases, sortName }) => [
    artistName,
    creditedAs,
    sortName,
    ...(aliases ?? []),
  ]);

/** Deduplicates non-empty values and converts them to strings. */
const present = (texts: readonly (string | number | null | undefined)[]): string[] => [
  ...new Set(texts.flatMap((text) => (text ? [String(text)] : []))),
];

/** Returns the deduplicated searchable text fields for a track. */
export function trackSearchTexts(track: {
  title: string;
  sortTitle?: string | null | undefined;
  album?: string | undefined;
  credits?: readonly SearchedCredit[] | undefined;
}): string[] {
  const credits = track.credits ?? [];
  return present([
    track.title,
    formatArtistCredits(credits),
    track.album,
    track.sortTitle,
    ...creditNames(credits),
  ]);
}

/** Returns the deduplicated searchable text fields for an album, artist, or playlist. */
export function collectionSearchTexts(collection: {
  title: string;
  sortTitle?: string | null | undefined;
  sortName?: string | null | undefined;
  year?: string | number | null | undefined;
  aliases?: readonly string[] | undefined;
  credits?: readonly SearchedCredit[] | undefined;
}): string[] {
  const credits = collection.credits ?? [];
  return present([
    collection.title,
    formatArtistCredits(credits),
    collection.year,
    collection.sortTitle,
    collection.sortName,
    ...(collection.aliases ?? []),
    ...creditNames(credits),
  ]);
}

/**
 * Builds a ranker combining {@link textMatcher} and `tag:` filters.
 * Returns null when the query contains neither search text nor tag filters.
 */
export function libraryMatcher(
  query: string,
  readings: SearchReadings,
): ((texts: () => SearchTexts, tagNames?: () => ReadonlySet<string>) => MatchRank) | null {
  const parsed = parseLibraryQuery(query);
  const filtered = parsed.includeTags.length > 0 || parsed.excludeTags.length > 0;
  if (!parsed.text && !filtered) {
    return null;
  }
  const rankOf = textMatcher(parsed.text, readings);
  return (texts, tagNames) =>
    !filtered || (tagNames !== undefined && matchesTagFilters(parsed, tagNames()))
      ? rankOf(texts())
      : 0;
}

/** Returns track IDs for an album or artist, sorted by album (for artists), disc, and track number. */
export function collectionTrackIds(
  entities: readonly PublicLibraryEntity[],
  kind: "album" | "artist",
  id: string,
): string[] {
  return entities
    .flatMap((entity) =>
      entity.entityType === "track" &&
      (kind === "album" ? entity.albumId === id : entity.credits.some((c) => c.artistId === id))
        ? [entity]
        : [],
    )
    .toSorted(
      (left, right) =>
        (kind === "artist" ? left.albumId.localeCompare(right.albumId) : 0) ||
        left.discNumber - right.discNumber ||
        left.trackNumber - right.trackNumber,
    )
    .map(({ id: trackId }) => trackId);
}
