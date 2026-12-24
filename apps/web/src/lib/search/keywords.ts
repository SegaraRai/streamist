import type { Collection } from "@streamist/client";

/** The names a collection is found by besides its title. */
export function collectionKeywords({
  aliases,
  sortName,
  sortTitle,
}: Pick<Collection, "aliases" | "sortName" | "sortTitle">): string[] {
  return [...(aliases ?? []), sortName, sortTitle].filter((name) => typeof name === "string");
}
