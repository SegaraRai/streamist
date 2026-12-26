import { foldText, lettersOf } from "./fold.ts";
import type { SearchReadings } from "./language-reading.ts";

/**
 * How closely texts match a query: 1 as it is written, 2 but for spaces and punctuation, 3 by each
 * of its words, in any order and wherever they are, 4 by how it or its words may be read, which
 * also finds texts that are read otherwise; 0 when they do not.
 */
export type MatchRank = 0 | 1 | 2 | 3 | 4;

/** The ranks of what matches, the closest first. */
export const MATCH_RANKS = [1, 2, 3, 4] as const satisfies readonly MatchRank[];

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

/** Matches texts with a folded query as a whole. */
function phraseMatcher(needle: string, readings: SearchReadings) {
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
            ? 4
            : 0;
      known.set(text, rank);
    }
    return rank;
  };
  return ({ each, together }: SearchTexts): MatchRank => {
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

/** What a word may not start after, in the scripts that put spaces between words. */
const SPACED = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}]";
const STARTS_SPACED = new RegExp(`^${SPACED}`, "u");

/**
 * Matches texts with the letters of one word of a query, as 3 or by its reading as 4. In a script
 * with spaces it has to start a word: anywhere else, short ones such as "7" are in nearly anything.
 */
function wordMatcher(letters: string, readings: SearchReadings) {
  const word = new RegExp(
    (STARTS_SPACED.test(letters) ? `(?<!${SPACED})` : "") +
      Array.from(letters).join("[^\\p{L}\\p{M}\\p{N}]*"),
    "u",
  );
  const readingMatchers = readings.flatMap((language) => language.matcher(letters) ?? []);
  const known = new Map<SearchText, 0 | 3 | 4>();
  const rankOf = (text: SearchText) => {
    let rank = known.get(text);
    if (rank === undefined) {
      rank =
        text.letters.includes(letters) && word.test(text.folded)
          ? 3
          : readingMatchers.some((matches) => matches(text.letters))
            ? 4
            : 0;
      known.set(text, rank);
    }
    return rank;
  };
  return ({ each }: SearchTexts): 0 | 3 | 4 => {
    let best: 0 | 3 | 4 = 0;
    for (const text of each) {
      const rank = rankOf(text);
      if (rank === 3) {
        return rank;
      }
      best ||= rank;
    }
    return best;
  };
}

/**
 * Matches texts with a query, whatever the differences that {@link foldText} ignores, and by the
 * readings given.
 */
export function textMatcher(query: string, readings: SearchReadings): TextMatcher {
  const needle = foldText(query).trim();
  const matchPhrase = phraseMatcher(needle, readings);
  const words = needle.split(/\s+/u);
  // Without what only separates the others, such as the dash between an artist and a title.
  const matchWords =
    words.length > 1
      ? [...new Set(words.map(lettersOf))]
          .filter(Boolean)
          .map((letters) => wordMatcher(letters, readings))
      : [];
  return (texts) => {
    const phrase = matchPhrase(texts);
    if ((phrase !== 0 && phrase < 3) || matchWords.length === 0) {
      return phrase;
    }
    let rank: MatchRank = 3;
    for (const matchWord of matchWords) {
      const word = matchWord(texts);
      if (word === 0) {
        return phrase;
      }
      if (word === 4) {
        rank = 4;
      }
    }
    return rank;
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
