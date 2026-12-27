import { foldText, lettersOf } from "./fold.ts";
import type { SearchReadings } from "./language-reading.ts";

/**
 * Search match quality rank (0 = no match):
 * 1 = folded substring match, 2 = punctuation-stripped match,
 * 3 = all query words matched in any order, 4 = phonetic/reading match.
 */
export type MatchRank = 0 | 1 | 2 | 3 | 4;

/** Non-zero match ranks ordered from highest to lowest relevance. */
export const MATCH_RANKS = [1, 2, 3, 4] as const satisfies readonly MatchRank[];

/** Pre-folded representation of a single searchable string. */
interface SearchText {
  folded: string;
  /** Without spaces and punctuation. */
  letters: string;
}

/** Prepared searchable fields for a single item (e.g., title and artist names). */
export interface SearchTexts {
  readonly each: readonly SearchText[];
  /** Space-joined concatenation of all folded fields for cross-field phrase matching. */
  readonly together: string;
}

/**
 * Creates a memoizing text preparer for {@link textMatcher}. Caches folded strings across items
 * (e.g., repeated artist names across tracks); retain the returned `SearchTexts` across queries.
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

/** Matches a folded query string as a contiguous phrase (ranks 1, 2, or 4). */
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
    // Check concatenated fields to match queries spanning multiple fields (e.g., title + artist).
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

/** Character class defining word-internal characters for space-delimited scripts. */
const SPACED = "[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}]";
const STARTS_SPACED = new RegExp(`^${SPACED}`, "u");

/**
 * Matches a single query word at rank 3 (literal) or rank 4 (reading). In space-delimited scripts,
 * requires a word-start boundary so short tokens like "7" do not match mid-word.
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

/** Builds a `TextMatcher` for `query` using {@link foldText} normalization and `readings`. */
export function textMatcher(query: string, readings: SearchReadings): TextMatcher {
  const needle = foldText(query).trim();
  const matchPhrase = phraseMatcher(needle, readings);
  const words = needle.split(/\s+/u);
  // Drop punctuation-only tokens (e.g., a separating dash between artist and title).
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

/** Filters and stably sorts `items` by ascending non-zero `MatchRank`. */
export function matchingItems<T>(items: readonly T[], rankOf: (item: T) => MatchRank): T[] {
  const ranked = items.map((item) => ({
    item,
    rank: rankOf(item),
  }));
  return MATCH_RANKS.flatMap((rank) =>
    ranked.filter((candidate) => candidate.rank === rank).map(({ item }) => item),
  );
}
