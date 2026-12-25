import { japaneseReading } from "./ja/reading.ts";
import type { SearchReadings } from "./language-reading.ts";

/**
 * The readings of every language that has them. Their data is large for a page to load, so what
 * searches is given them instead of importing them.
 */
export const searchReadings: SearchReadings = [japaneseReading];
