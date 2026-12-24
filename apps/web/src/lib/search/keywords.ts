import type { Collection } from "@streamist/client";

/** The names a collection is found by besides its title. */
export function collectionKeywords({ aliases, sortName, sortTitle }: Collection): string[] {
  return [...(aliases ?? []), sortName, sortTitle].filter((name) => typeof name === "string");
}
