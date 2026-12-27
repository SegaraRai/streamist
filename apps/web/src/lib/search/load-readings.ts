import type { SearchReadings } from "@streamist/core/search";

/** Lazily loads the phonetic reading lookup table for search matching. */
export async function loadSearchReadings(): Promise<SearchReadings> {
  return (await import("./readings.ts")).searchReadings;
}
