import type { SearchReadings } from "@streamist/core/search";

/** Loads what finds text by its reading. */
export async function loadSearchReadings(): Promise<SearchReadings> {
  return (await import("./readings.ts")).searchReadings;
}
