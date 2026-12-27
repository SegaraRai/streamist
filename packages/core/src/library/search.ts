import {
  matchingItems,
  textMatcher,
  textPreparer,
  type MatchRank,
  type SearchReadings,
  type SearchTexts,
} from "../search/index.ts";
import { formatArtistCredits, type CreditRole } from "./credits.ts";
import { tagNameKey } from "./entities.ts";
import { effectiveTrackTagIds } from "./profiles.ts";
import type { PublicAlbum, PublicLibraryEntity, PublicTrack } from "./public-library.ts";

/** Maximum character length for search queries accepted by the server and agent tools. */
export const SEARCH_QUERY_MAX_LENGTH = 512;

export type LibrarySearchKind = "artist" | "album" | "playlist" | "track";

type LibrarySearchResult = {
  id: string;
  kind: LibrarySearchKind;
  title: string;
};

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

/** Builds a lookup returning normalized effective tag names for an album or track (including inherited album tags). */
function effectiveTagNames(entities: readonly PublicLibraryEntity[]) {
  const tagNames = new Map<string, string>();
  const albums = new Map<string, { tagIds: readonly string[] }>();
  for (const entity of entities) {
    if (entity.entityType === "tag") {
      tagNames.set(entity.id, tagNameKey(entity.name));
    } else if (entity.entityType === "album") {
      albums.set(entity.id, entity);
    }
  }
  return (item: PublicAlbum | PublicTrack) =>
    new Set(
      (item.entityType === "track"
        ? effectiveTrackTagIds(item, albums.get(item.albumId))
        : item.tagIds
      ).flatMap((id) => tagNames.get(id) ?? []),
    );
}

/**
 * Searches titles, artist names, aliases, and sort names with optional `tag:` filters
 * ({@link parseLibraryQuery}), ordered by match rank. Albums match direct tags and tracks match
 * effective tags; artists and playlists are excluded when tag filters are present.
 * For bulk mutations, use {@link tracksToEdit} instead.
 */
export function searchLibrary(
  entities: readonly PublicLibraryEntity[],
  query: string,
  readings: SearchReadings,
  kind?: LibrarySearchKind,
): LibrarySearchResult[] {
  const rankOf = libraryMatcher(query, readings);
  if (!rankOf) {
    return [];
  }
  const names = new Map<string, string[]>();
  for (const entity of entities) {
    if (entity.entityType === "artist") {
      names.set(entity.id, present([entity.name, entity.sortName, ...entity.aliases]));
    }
  }
  const tagNamesOf = effectiveTagNames(entities);
  const searched = entities.flatMap((entity) =>
    entity.entityType === "image" ||
    entity.entityType === "attachment" ||
    entity.entityType === "tag" ||
    (kind && kind !== entity.entityType)
      ? []
      : [entity],
  );
  const prepare = textPreparer();
  const matches = matchingItems(searched, (entity) => {
    const textsOf = () => {
      if (entity.entityType === "artist") {
        return names.get(entity.id)!;
      }
      if (entity.entityType === "playlist") {
        return [entity.title];
      }
      return present([
        entity.title,
        entity.sortTitle,
        ...entity.credits.flatMap(({ creditedAs, artistId }) => [
          creditedAs,
          ...(names.get(artistId) ?? []),
        ]),
      ]);
    };
    const texts = () => prepare(textsOf());
    return entity.entityType === "album" || entity.entityType === "track"
      ? rankOf(texts, () => tagNamesOf(entity))
      : rankOf(texts);
  });
  return matches.map((entity) => ({
    id: entity.id,
    kind: entity.entityType,
    title: entity.entityType === "artist" ? entity.name : entity.title,
  }));
}

/**
 * Returns track IDs selected for bulk editing, in library order. Uses stricter matching than
 * search (only NFKC width and case are folded, and the query must match within a single title
 * or artist name) to avoid unintended edits from fuzzy or phonetic matches.
 */
export function tracksToEdit(entities: readonly PublicLibraryEntity[], query: string): string[] {
  const { text, ...filters } = parseLibraryQuery(query);
  const needle = tagNameKey(text);
  if (!needle && filters.includeTags.length === 0 && filters.excludeTags.length === 0) {
    return [];
  }
  const names = new Map<string, string[]>();
  for (const entity of entities) {
    if (entity.entityType === "artist") {
      names.set(entity.id, [entity.name, ...entity.aliases]);
    }
  }
  const tagNamesOf = effectiveTagNames(entities);
  return entities.flatMap((entity) =>
    entity.entityType === "track" &&
    matchesTagFilters(filters, tagNamesOf(entity)) &&
    [
      entity.title,
      ...entity.credits.flatMap(({ creditedAs, artistId }) => [
        creditedAs ?? "",
        ...(names.get(artistId) ?? []),
      ]),
    ].some((name) => tagNameKey(name).includes(needle))
      ? [entity.id]
      : [],
  );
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
