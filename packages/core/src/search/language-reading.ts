/**
 * Language-specific phonetic/reading matcher for scripts whose readings differ from written text.
 * Activation is determined by the query script rather than the UI locale.
 */
export interface LanguageReading {
  /**
   * Returns a predicate testing whether a folded letter string can be read as `query`, or null if
   * `query` is not a reading in this language. Supports trailing prefix matches while typing.
   */
  matcher(query: string): ((letters: string) => boolean) | null;
}

export type SearchReadings = readonly LanguageReading[];
