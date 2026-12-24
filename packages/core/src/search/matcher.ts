import { foldText, lettersOf } from "./fold.ts";
import type { SearchReadings } from "./readings.ts";

/**
 * How closely a text matches a query: 1 as it is written, 2 but for spaces and punctuation, 3 by
 * how it may be read, which also finds texts that are read otherwise; 0 when it does not.
 */
export type MatchRank = 0 | 1 | 2 | 3;

/** The ranks of what matches, the closest first. */
export const MATCH_RANKS = [1, 2, 3] as const satisfies readonly MatchRank[];

/** The matches of an item's texts, such as its title and the names of its artists. */
export type TextMatcher = (texts: readonly string[]) => MatchRank;

/**
 * Matches texts with a query, whatever the differences that {@link foldText} ignores. Without
 * `readings`, only what is written like the query matches, which is what choosing items to change
 * needs.
 */
export function textMatcher(query: string, readings: SearchReadings | null): TextMatcher {
  const needle = foldText(query).trim();
  const letters = lettersOf(needle);
  const readingMatchers = (readings ?? []).flatMap((language) => language.matcher(letters) ?? []);
  /** What each text came to, since the tracks of an artist repeat their name. */
  const known = new Map<
    string,
    {
      folded: string;
      rank: MatchRank;
    }
  >();
  const look = (text: string) => {
    let found = known.get(text);
    if (!found) {
      const folded = foldText(text);
      const own = lettersOf(folded);
      const rank = folded.includes(needle)
        ? 1
        : !readings
          ? 0
          : letters.length > 1 && own.includes(letters)
            ? 2
            : readingMatchers.some((matches) => matches(own))
              ? 3
              : 0;
      found = {
        folded,
        rank,
      };
      known.set(text, found);
    }
    return found;
  };
  return (texts) => {
    const looked = texts.map(look);
    let best: MatchRank = 0;
    for (const { rank } of looked) {
      if (rank !== 0 && (best === 0 || rank < best)) {
        best = rank;
      }
    }
    // A query may name several of the texts at once, such as a title and its artist.
    return best !== 1 &&
      looked
        .map(({ folded }) => folded)
        .join(" ")
        .includes(needle)
      ? 1
      : best;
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
