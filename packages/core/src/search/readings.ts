import { japaneseReading } from "./ja/reading.ts";

/**
 * How one language finds text by its reading, where the reading is written unlike the text. What
 * is typed decides whether a language applies, not the language of the page.
 */
export interface LanguageReading {
  /**
   * What tells whether a text may be read as the query, or null for a query that does not write a
   * reading of this language. The query and the texts are the letters of folded text, and the
   * query may end within a reading, as while it is typed.
   */
  matcher(query: string): ((letters: string) => boolean) | null;
}

export type SearchReadings = readonly LanguageReading[];

/**
 * The readings of every language that has them. Their data is large for a page to load, so what
 * searches is given them instead of importing them.
 */
export const searchReadings: SearchReadings = [japaneseReading];
