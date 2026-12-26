import { foldText, lettersOf } from "./fold.ts";
import type { SearchReadings } from "./language-reading.ts";

/**
 * How closely a text matches a query: 1 as it is written, 2 but for spaces and punctuation, 3 by
 * how it may be read, which also finds texts that are read otherwise; 0 when it does not.
 */
export type MatchRank = 0 | 1 | 2 | 3;

/** The ranks of what matches, the closest first. */
export const MATCH_RANKS = [1, 2, 3] as const satisfies readonly MatchRank[];

/** A text as search compares it. */
interface SearchText {
  folded: string;
  /** Without spaces and punctuation. */
  letters: string;
}

/** The texts an item is found by, such as its title and the names of its artists. */
export interface SearchTexts {
  readonly each: readonly SearchText[];
  /** One after the other, folded. */
  readonly together: string;
}

/**
 * Prepares texts for {@link textMatcher}, which takes most of the time of a search: keep what it
 * returns to search the same items again. One of these folds a text once however many items have
 * it, since the tracks of an artist repeat their name.
 */
export function textPreparer(): (texts: readonly string[]) => SearchTexts {
  const known = new Map<string, SearchText>();
  const prepare = (text: string) => {
    let prepared = known.get(text);
    if (!prepared) {
      const folded = foldText(text);
      prepared = {
        folded,
        letters: lettersOf(folded),
      };
      known.set(text, prepared);
    }
    return prepared;
  };
  return (texts) => {
    const each = texts.map(prepare);
    return {
      each,
      together: each.map(({ folded }) => folded).join(" "),
    };
  };
}

export type TextMatcher = (texts: SearchTexts) => MatchRank;

/**
 * Matches texts with a query, whatever the differences that {@link foldText} ignores, and by the
 * readings given.
 */
export function textMatcher(query: string, readings: SearchReadings): TextMatcher {
  const needle = foldText(query).trim();
  const letters = lettersOf(needle);
  const readingMatchers = readings.flatMap((language) => language.matcher(letters) ?? []);
  const known = new Map<SearchText, MatchRank>();
  const rankOf = (text: SearchText): MatchRank => {
    let rank = known.get(text);
    if (rank === undefined) {
      rank = text.folded.includes(needle)
        ? 1
        : letters.length > 1 && text.letters.includes(letters)
          ? 2
          : readingMatchers.some((matches) => matches(text.letters))
            ? 3
            : 0;
      known.set(text, rank);
    }
    return rank;
  };
  return ({ each, together }) => {
    // Also finds a query that names several of the texts at once, such as a title and its artist.
    if (together.includes(needle)) {
      return 1;
    }
    let best: MatchRank = 0;
    for (const text of each) {
      const rank = rankOf(text);
      if (rank !== 0 && (best === 0 || rank < best)) {
        best = rank;
      }
    }
    return best;
  };
}

/** The items that match, the closest first and otherwise in the order they came in. */
export function matchingItems<T>(items: readonly T[], rankOf: (item: T) => MatchRank): T[] {
  const ranked = items.map((item) => ({
    item,
    rank: rankOf(item),
  }));
  return MATCH_RANKS.flatMap((rank) =>
    ranked.filter((candidate) => candidate.rank === rank).map(({ item }) => item),
  );
}
