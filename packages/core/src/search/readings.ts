import { japaneseReading } from "./ja/reading.ts";
import type { SearchReadings } from "./language-reading.ts";

/**
 * All registered language reading tables. Passed explicitly to search functions rather than
 * imported directly so callers that do not need them avoid bundling the reading data.
 */
export const searchReadings: SearchReadings = [japaneseReading];
