import type { Collection } from "@streamist/client";

/** Returns alternate search keywords (aliases and sort names) for a collection. */
export function collectionKeywords({
  aliases,
  sortName,
  sortTitle,
}: Pick<Collection, "aliases" | "sortName" | "sortTitle">): string[] {
  return [...(aliases ?? []), sortName, sortTitle].filter((name) => typeof name === "string");
}
