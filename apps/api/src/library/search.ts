import { parseLibraryQuery, tagNameKey } from "@streamist/core/library";
import {
  MATCH_RANKS,
  foldText,
  lettersOf,
  searchReadings,
  textMatcher,
  type MatchRank,
} from "@streamist/core/search";

import listTagNames from "./queries/search/list-tag-names.sql";
import listTitles from "./queries/search/list-titles.sql";
import listTracksToMatch from "./queries/search/list-tracks-to-match.sql";
import searchAlbums from "./queries/search/search-albums.sql";
import searchArtists from "./queries/search/search-artists.sql";
import searchPlaylists from "./queries/search/search-playlists.sql";
import searchTracks from "./queries/search/search-tracks.sql";
import { eachRow } from "./rows.ts";
import type { LibraryScope } from "./scope.ts";
import { refreshTexts } from "./texts.ts";

export const SEARCHED_KINDS = ["album", "artist", "playlist", "track"] as const;
export type SearchedKind = (typeof SEARCHED_KINDS)[number];

/** Search results for a single entity type. */
export interface KindMatches {
  /** Total match count. */
  count: number;
  /** Matching IDs grouped by rank, in library list order, capped at the requested limit. */
  ids: Record<Exclude<MatchRank, 0>, string[]>;
}

/**
 * Computes SQL prefilter criteria that every match for `text` must satisfy, reducing non-matching
 * rows passed to the JS matcher. Each word must appear in a punctuation-stripped field or match via
 * kana/reading conversion (which requires readable characters).
 */
function narrowing(text: string): {
  symbols: string;
  wordsJson: string;
} {
  const needle = foldText(text).trim();
  const words = needle
    .split(/\s+/u)
    .map(lettersOf)
    .filter((letters) => letters !== "");
  return {
    // Only punctuation: found as it is, within one field unless it has spaces.
    symbols: words.length === 0 && !/\s/u.test(needle) ? needle : "",
    wordsJson: JSON.stringify(
      words.map((letters) => [
        letters,
        searchReadings.some((language) => language.matcher(letters) !== null),
      ]),
    ),
  };
}

/** Required and excluded tags for albums and tracks (matched directly or inherited from the album). */
function tagFilter(
  scope: LibraryScope,
  includeTags: readonly string[],
  excludeTags: readonly string[],
): {
  includedNames: number;
  includedJson: string;
  excludedJson: string;
} {
  const included = [...new Set(includeTags)];
  const tags = listTagNames.runSync(scope.lib.sql).map(({ id, name }) => ({
    id,
    key: tagNameKey(name),
  }));
  return {
    includedNames: included.length,
    includedJson: JSON.stringify(
      tags.flatMap(({ id, key }) => (included.includes(key) ? [[key, id]] : [])),
    ),
    excludedJson: JSON.stringify(
      tags.flatMap(({ id, key }) => (excludeTags.includes(key) ? [id] : [])),
    ),
  };
}

/**
 * Searches entities visible to the profile for `query`, retaining up to `keep` IDs per entity type
 * and rank. Returns null for an empty query. SQL prefilters most rows and the remaining candidates
 * are matched streaming row-by-row to bound memory usage.
 */
export function searchLibraryTexts(
  scope: LibraryScope,
  query: string,
  keep: number,
  kinds: readonly SearchedKind[] = SEARCHED_KINDS,
): Record<SearchedKind, KindMatches> | null {
  const { text, includeTags, excludeTags } = parseLibraryQuery(query);
  const byTag = includeTags.length > 0 || excludeTags.length > 0;
  if (!text && !byTag) {
    return null;
  }
  refreshTexts(scope.lib);
  const rankOf = textMatcher(text, searchReadings);
  const { sql } = scope.lib;
  const named = {
    profileId: scope.profile.id,
    ...narrowing(text),
  };
  const filtered = {
    ...named,
    ...tagFilter(scope, includeTags, excludeTags),
  };
  const rowsOf = {
    album: () => eachRow(sql, searchAlbums, filtered),
    artist: () => eachRow(sql, searchArtists, named),
    playlist: () => eachRow(sql, searchPlaylists, named),
    track: () => eachRow(sql, searchTracks, filtered),
  };
  const search = (kind: SearchedKind): KindMatches => {
    const matches: KindMatches = { count: 0, ids: { 1: [], 2: [], 3: [], 4: [] } };
    // Artists and playlists have no tags to filter by.
    if (!kinds.includes(kind) || (byTag && (kind === "artist" || kind === "playlist"))) {
      return matches;
    }
    // Repeated field values (such as an album title shared across tracks) are memoized by the matcher.
    const known = new Map<string, { folded: string; letters: string }>();
    for (const row of rowsOf[kind]()) {
      const letters = row.letters.split("\n");
      const each = row.folded.split("\n").map((folded, index) => {
        let field = known.get(folded);
        if (!field) {
          field = { folded, letters: letters[index] ?? "" };
          known.set(folded, field);
        }
        return field;
      });
      const rank = rankOf({ each, together: each.map(({ folded }) => folded).join(" ") });
      if (rank === 0) {
        continue;
      }
      matches.count += 1;
      if (matches.ids[rank].length < keep) {
        matches.ids[rank].push(row.id);
      }
    }
    return matches;
  };
  return {
    album: search("album"),
    artist: search("artist"),
    playlist: search("playlist"),
    track: search("track"),
  };
}

/** Returns a paginated slice of matches for `kinds` ordered by rank, along with the total count. */
export function searchPage(
  scope: LibraryScope,
  query: string,
  {
    kinds,
    offset,
    limit,
  }: {
    kinds: readonly SearchedKind[];
    offset: number;
    limit: number;
  },
  /** Additional entity types for which to return match counts. */
  counted: readonly SearchedKind[] = kinds,
): {
  total: number;
  counts: Record<SearchedKind, number>;
  page: {
    id: string;
    kind: SearchedKind;
  }[];
} {
  const found = searchLibraryTexts(scope, query, offset + limit, counted);
  const counts = Object.fromEntries(
    SEARCHED_KINDS.map((kind) => [kind, found?.[kind].count ?? 0]),
  ) as Record<SearchedKind, number>;
  return {
    total: kinds.reduce((sum, kind) => sum + counts[kind], 0),
    counts,
    page: found
      ? MATCH_RANKS.flatMap((rank) =>
          kinds.flatMap((kind) =>
            found[kind].ids[rank].map((id) => ({
              id,
              kind,
            })),
          ),
        ).slice(offset, offset + limit)
      : [],
  };
}

/** Returns ranked matches across all entity types starting at `offset`. */
export function searchResults(
  scope: LibraryScope,
  query: string,
  {
    kind,
    offset,
    limit,
  }: {
    kind?: SearchedKind | undefined;
    offset: number;
    limit: number;
  },
): {
  total: number;
  results: {
    id: string;
    kind: SearchedKind;
    title: string;
  }[];
} {
  const kinds: readonly SearchedKind[] = kind ? [kind] : SEARCHED_KINDS;
  const found = searchLibraryTexts(scope, query, offset + limit, kinds);
  if (!found) {
    return {
      total: 0,
      results: [],
    };
  }
  const { total, page } = searchPage(scope, query, {
    kinds,
    offset,
    limit,
  });
  const titles = new Map<string, string>(
    listTitles
      .runSync(scope.lib.sql, {
        idsJson: JSON.stringify(page.map(({ id }) => id)),
      })
      .map((row) => [row.id, row.title]),
  );
  return {
    total,
    results: page.map((result) => ({
      ...result,
      title: titles.get(result.id)!,
    })),
  };
}

/**
 * Lists the tracks that a batch edit of `query` changes, in library order. As a guard against
 * unintended edits it matches more strictly than search: only width and case are ignored, and the
 * query must be within a single title or artist name.
 */
export function tracksMatching(
  scope: LibraryScope,
  query: string,
  limit: number,
): {
  total: number;
  trackIds: string[];
} {
  const { text, includeTags, excludeTags } = parseLibraryQuery(query);
  const needle = tagNameKey(text);
  if (!needle && includeTags.length === 0 && excludeTags.length === 0) {
    return { total: 0, trackIds: [] };
  }
  refreshTexts(scope.lib);
  let total = 0;
  const trackIds: string[] = [];
  for (const { id, title, names_json: names } of eachRow(scope.lib.sql, listTracksToMatch, {
    profileId: scope.profile.id,
    folded: needle ? foldText(text).trim() : "",
    ...tagFilter(scope, includeTags, excludeTags),
  })) {
    const texts = [title, ...names];
    if (texts.some((name) => tagNameKey(name).includes(needle))) {
      total += 1;
      if (trackIds.length < limit) {
        trackIds.push(id);
      }
    }
  }
  return {
    total,
    trackIds,
  };
}
