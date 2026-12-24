import { formatArtistCredits, type CreditRole } from "./credits.ts";
import { tagNameKey } from "./entities.ts";
import { effectiveTrackTagIds } from "./profiles.ts";
import type { PublicLibraryEntity } from "./public-library.ts";
import { matchingItems, textMatcher, type MatchRank, type SearchReadings } from "./search/index.ts";

export type LibrarySearchKind = "artist" | "album" | "playlist" | "track";

export type LibrarySearchResult = {
  id: string;
  kind: LibrarySearchKind;
  title: string;
};

export interface LibraryQuery {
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
export function matchesTagFilters(
  query: Pick<LibraryQuery, "includeTags" | "excludeTags">,
  tagNames: ReadonlySet<string>,
): boolean {
  return (
    query.includeTags.every((name) => tagNames.has(name)) &&
    !query.excludeTags.some((name) => tagNames.has(name))
  );
}

/** A credit as the search page looks in it, with the names of its artist. */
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

/** The texts there are, each once. */
const present = (texts: readonly (string | number | null | undefined)[]): string[] => [
  ...new Set(texts.flatMap((text) => (text ? [String(text)] : []))),
];

/** The texts of a track that the search page looks in. */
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

/** The texts of an album, an artist or a playlist that the search page looks in. */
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
 * How closely something matches a query: by its texts, as {@link textMatcher} ranks them, and, for
 * what can carry tags, by the `tag:` filters. Null when the query asks for nothing.
 */
export function libraryMatcher(
  query: string,
  readings: SearchReadings | null,
): ((texts: () => readonly string[], tagNames?: () => ReadonlySet<string>) => MatchRank) | null {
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

/**
 * Searches titles, artist names, aliases and sort names, narrowed by the `tag:` filters of
 * {@link parseLibraryQuery}, with the closest matches first. Albums match on their own tags and
 * tracks on their effective tags; artists and playlists never match a query with tag filters.
 * Pass no `readings` to choose what to change: readings also find what is only read similarly.
 */
export function searchLibrary(
  entities: readonly PublicLibraryEntity[],
  query: string,
  readings: SearchReadings | null,
  kind?: LibrarySearchKind,
): LibrarySearchResult[] {
  const rankOf = libraryMatcher(query, readings);
  if (!rankOf) {
    return [];
  }
  const names = new Map<string, string[]>();
  const tagNames = new Map<string, string>();
  const albums = new Map<string, { tagIds: readonly string[] }>();
  for (const entity of entities) {
    if (entity.entityType === "artist") {
      names.set(entity.id, present([entity.name, entity.sortName, ...entity.aliases]));
    } else if (entity.entityType === "tag") {
      tagNames.set(entity.id, tagNameKey(entity.name));
    } else if (entity.entityType === "album") {
      albums.set(entity.id, entity);
    }
  }
  const namesOf = (tagIds: readonly string[]) =>
    new Set(tagIds.flatMap((id) => tagNames.get(id) ?? []));
  const searched = entities.flatMap((entity) =>
    entity.entityType === "image" ||
    entity.entityType === "tag" ||
    (kind && kind !== entity.entityType)
      ? []
      : [entity],
  );
  const matches = matchingItems(searched, (entity) => {
    const texts = () => {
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
    if (entity.entityType === "album") {
      return rankOf(texts, () => namesOf(entity.tagIds));
    }
    if (entity.entityType === "track") {
      return rankOf(texts, () => namesOf(effectiveTrackTagIds(entity, albums.get(entity.albumId))));
    }
    return rankOf(texts);
  });
  return matches.map((entity) => ({
    id: entity.id,
    kind: entity.entityType,
    title: entity.entityType === "artist" ? entity.name : entity.title,
  }));
}

/** The tracks of an album, or an artist's by album, in disc and track order. */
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
