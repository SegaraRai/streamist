import { formatArtistCredits, type CreditRole } from "./credits.ts";
import { tagNameKey } from "./entities.ts";
import { effectiveTrackTagIds } from "./profiles.ts";
import type { PublicLibraryEntity } from "./public-library.ts";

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
  return { text, includeTags, excludeTags };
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
  creditedAs?: string | null | undefined;
  leadingJoin?: string | null | undefined;
  role: CreditRole;
}

const creditNames = (credits: readonly SearchedCredit[]) =>
  credits.flatMap(({ artistName, creditedAs, aliases }) => [
    artistName,
    creditedAs ?? "",
    ...(aliases ?? []),
  ]);

/** The text of a track that the search page looks in. */
export function trackSearchText(track: {
  title: string;
  album?: string | undefined;
  credits?: readonly SearchedCredit[] | undefined;
}): string {
  const credits = track.credits ?? [];
  return [
    track.title,
    formatArtistCredits(credits),
    track.album ?? "",
    ...creditNames(credits),
  ].join(" ");
}

/** The text of an album, an artist or a playlist that the search page looks in. */
export function collectionSearchText(collection: {
  title: string;
  year?: string | number | null | undefined;
  aliases?: readonly string[] | undefined;
  credits?: readonly SearchedCredit[] | undefined;
}): string {
  const credits = collection.credits ?? [];
  return [
    collection.title,
    formatArtistCredits(credits),
    collection.year ?? "",
    ...(collection.aliases ?? []),
    ...creditNames(credits),
  ].join(" ");
}

/**
 * How the search page decides what matches a query, on the server and in the browser alike: by
 * its text and, for what can carry tags, by its `tag:` filters. Null when the query asks for
 * nothing.
 */
export function libraryMatcher(
  query: string,
): ((text: () => string, tagNames?: () => ReadonlySet<string>) => boolean) | null {
  const parsed = parseLibraryQuery(query);
  const needle = parsed.text.toLowerCase();
  const filtered = parsed.includeTags.length > 0 || parsed.excludeTags.length > 0;
  if (!needle && !filtered) {
    return null;
  }
  return (text, tagNames) =>
    (!filtered || (tagNames !== undefined && matchesTagFilters(parsed, tagNames()))) &&
    text().toLowerCase().includes(needle);
}

/**
 * Case- and width-insensitive substring search over titles, artist names and aliases, narrowed by
 * the `tag:` filters of {@link parseLibraryQuery}. Albums match on their own tags and tracks on
 * their effective tags; artists and playlists never match a query with tag filters.
 */
export function searchLibrary(
  entities: readonly PublicLibraryEntity[],
  query: string,
  kind?: LibrarySearchKind,
): LibrarySearchResult[] {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const parsed = parseLibraryQuery(query);
  const needle = normalize(parsed.text);
  const filtered = parsed.includeTags.length > 0 || parsed.excludeTags.length > 0;
  const names = new Map<string, string[]>();
  const tagNames = new Map<string, string>();
  const albums = new Map<string, { tagIds: readonly string[] }>();
  for (const entity of entities) {
    if (entity.entityType === "artist") {
      names.set(entity.id, [entity.name, ...entity.aliases]);
    } else if (entity.entityType === "tag") {
      tagNames.set(entity.id, tagNameKey(entity.name));
    } else if (entity.entityType === "album") {
      albums.set(entity.id, entity);
    }
  }
  const namesOf = (tagIds: readonly string[]) =>
    new Set(tagIds.flatMap((id) => tagNames.get(id) ?? []));
  return entities.flatMap((entity) => {
    if (
      entity.entityType === "image" ||
      entity.entityType === "tag" ||
      (kind && kind !== entity.entityType)
    ) {
      return [];
    }
    if (filtered) {
      const tagIds =
        entity.entityType === "album"
          ? entity.tagIds
          : entity.entityType === "track"
            ? effectiveTrackTagIds(entity, albums.get(entity.albumId))
            : null;
      if (!tagIds || !matchesTagFilters(parsed, namesOf(tagIds))) {
        return [];
      }
    }
    const title = entity.entityType === "artist" ? entity.name : entity.title;
    const fields = [title];
    if (entity.entityType === "artist") {
      fields.push(...entity.aliases);
    }
    if (entity.entityType === "album" || entity.entityType === "track") {
      for (const credit of entity.credits) {
        fields.push(credit.creditedAs ?? "", ...(names.get(credit.artistId) ?? []));
      }
    }
    return fields.some((field) => normalize(field).includes(needle))
      ? [{ id: entity.id, kind: entity.entityType, title }]
      : [];
  });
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
