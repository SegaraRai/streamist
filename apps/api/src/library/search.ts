import { parseLibraryQuery, tagNameKey } from "@streamist/core/library";
import {
  MATCH_RANKS,
  foldText,
  lettersOf,
  searchReadings,
  textMatcher,
  type MatchRank,
} from "@streamist/core/search";

import type { LibraryScope } from "./scope.ts";
import { refreshTexts } from "./texts.ts";

export const SEARCHED_KINDS = ["album", "artist", "playlist", "track"] as const;
export type SearchedKind = (typeof SEARCHED_KINDS)[number];

/** What a search found of one kind. */
export interface KindMatches {
  /** How many match. */
  count: number;
  /** IDs by rank, each in the order of the library's lists and at most as many as asked for. */
  ids: Record<Exclude<MatchRank, 0>, string[]>;
}

const LISTED: Record<SearchedKind, { from: string; order: string }> = {
  album: { from: "albums", order: "entity.created_at DESC, entity.id DESC" },
  artist: { from: "artists", order: "text.sort_key, text.id" },
  playlist: { from: "playlists", order: "text.sort_key, text.id" },
  track: {
    from: "tracks",
    order: "entity.album_id, entity.disc_number, entity.track_number, entity.id",
  },
};

/** An SQL string; SQLite would end the statement at a NUL. */
const quoted = (text: string) => `'${text.replaceAll("\0", "").replaceAll("'", "''")}'`;

/**
 * Conditions that every match of `text` fulfils, so that the matcher sees few others. Each word is in
 * some field with punctuation left out, or can be read there, which needs characters with readings.
 */
function narrowing(text: string): string {
  const needle = foldText(text).trim();
  const words = needle
    .split(/\s+/u)
    .map(lettersOf)
    .filter((letters) => letters !== "");
  if (words.length === 0) {
    // Only punctuation: found as it is, within one field unless it has spaces.
    return needle === "" || /\s/u.test(needle)
      ? "TRUE"
      : `instr(text.folded, ${quoted(needle)}) > 0`;
  }
  return words
    .map((letters) => {
      const written = `instr(text.letters, ${quoted(letters)}) > 0`;
      const read = searchReadings.some((language) => language.matcher(letters) !== null);
      return read ? `(${written} OR text.readable = 1)` : written;
    })
    .join(" AND ");
}

/** The condition that an album or track has, itself or from its album, a tag with one of these names. */
function tagged(scope: LibraryScope, kind: "album" | "track", names: readonly string[]): string {
  const wanted = new Set(names);
  const ids = scope.lib.sql
    .exec<{ id: string; name: string }>("SELECT id, name FROM tags")
    .toArray()
    .flatMap(({ id, name }) => (wanted.has(tagNameKey(name)) ? [quoted(id)] : []));
  if (ids.length === 0) {
    return "FALSE";
  }
  const on = (owner: "album" | "track", id: string) =>
    `EXISTS (SELECT 1 FROM ${owner}_tags AS tagged
      WHERE tagged.${owner}_id = ${id} AND tagged.tag_id IN (${ids.join(", ")}))`;
  return kind === "album"
    ? on("album", "entity.id")
    : `(${on("track", "entity.id")} OR ${on("album", "entity.album_id")})`;
}

/**
 * Finds what matches `query` among what the profile sees, keeping up to `keep` IDs of each kind and
 * rank. Returns null when the query is empty. SQL leaves out most of the library, and the rest is
 * matched row by row, so that it is never in memory at once.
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
  const narrowed = narrowing(text);
  const search = (kind: SearchedKind): KindMatches => {
    const matches: KindMatches = { count: 0, ids: { 1: [], 2: [], 3: [], 4: [] } };
    // Artists and playlists have no tags to filter by.
    if (!kinds.includes(kind) || (byTag && (kind === "artist" || kind === "playlist"))) {
      return matches;
    }
    const { from, order } = LISTED[kind];
    const filters =
      kind === "album" || kind === "track"
        ? [
            ...includeTags.map((name) => tagged(scope, kind, [name])),
            ...(excludeTags.length > 0 ? [`NOT ${tagged(scope, kind, excludeTags)}`] : []),
          ]
        : [];
    // Fields repeat, such as the album of its tracks, and the matcher remembers those it has seen.
    const known = new Map<string, { folded: string; letters: string }>();
    for (const row of scope.rows<{ id: string; folded: string; letters: string }>(
      `SELECT entity.id, text.folded, text.letters
      FROM ${from} AS entity CROSS JOIN library_texts AS text ON text.id = entity.id
      WHERE ${[
        narrowed,
        ...filters,
        kind === "track" ? scope.seesTrack("entity") : scope.sees(kind, "entity.id"),
      ].join(" AND ")}
      ORDER BY ${order}`,
    )) {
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

/** Returns a stretch of the matches of `kinds`, the best first, and how many there are. */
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
  /** Kinds to count besides. */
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

/** Lists the matches of all kinds, the best first, from `offset`. */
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
  results: { id: string; kind: SearchedKind; title: string }[];
} {
  const kinds: readonly SearchedKind[] = kind ? [kind] : SEARCHED_KINDS;
  const found = searchLibraryTexts(scope, query, offset + limit, kinds);
  if (!found) {
    return { total: 0, results: [] };
  }
  const { total, page } = searchPage(scope, query, {
    kinds,
    offset,
    limit,
  });
  const titles = new Map<string, string>();
  for (const each of kinds) {
    const ids = page.flatMap((result) => (result.kind === each ? [result.id] : []));
    for (const row of scope.lib.sql.exec<{ id: string; title: string }>(
      `SELECT id, ${each === "artist" ? "name" : "title"} AS title FROM ${LISTED[each].from}
      WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),
    )) {
      titles.set(row.id, row.title);
    }
  }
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
  const conditions = [
    // Folding only makes texts more alike, so this keeps every match.
    needle ? `instr(text.folded, ${quoted(foldText(text).trim())}) > 0` : "TRUE",
    ...includeTags.map((name) => tagged(scope, "track", [name])),
    ...(excludeTags.length > 0 ? [`NOT ${tagged(scope, "track", excludeTags)}`] : []),
    scope.seesTrack("entity"),
  ];
  let total = 0;
  const trackIds: string[] = [];
  for (const { id, title, names } of scope.rows<{ id: string; title: string; names: string }>(
    `SELECT entity.id, entity.title, (
        SELECT json_group_array(name) FROM (
          SELECT credit.credited_as AS name FROM track_credits AS credit
          WHERE credit.track_id = entity.id AND credit.credited_as IS NOT NULL
          UNION ALL
          SELECT artist.name FROM track_credits AS credit
          JOIN artists AS artist ON artist.id = credit.artist_id WHERE credit.track_id = entity.id
          UNION ALL
          SELECT alias.name FROM track_credits AS credit
          JOIN artist_aliases AS alias ON alias.artist_id = credit.artist_id
          WHERE credit.track_id = entity.id
        )
      ) AS names
    FROM tracks AS entity JOIN library_texts AS text ON text.id = entity.id
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${LISTED.track.order}`,
  )) {
    const texts = [title, ...(JSON.parse(names) as string[])];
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
