import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import listArtistNames from "./queries/entities/list-artist-names.sql";

export interface ResolvedArtistName {
  id: string;
  /** Set when the tag name matched an existing artist's alias rather than its canonical name. */
  creditedAs: string | null;
}

/** Normalizes an artist name for case-, width-, and whitespace-insensitive matching. */
export function artistNameKey(name: string): string {
  return name.normalize("NFKC").replaceAll(/\s+/gu, " ").trim().toLocaleLowerCase("en-US");
}

function parseAliases(raw: readonly string[] | string | null | undefined): readonly string[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw !== "string") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Maps each artist name to an existing artist ID (matching by canonical name or unique alias) or
 * allocates a new ID. Alias matches preserve the original tag wording in `creditedAs` so releases
 * retain their credit text while linking to the canonical artist.
 */
export function resolveArtistNames(
  existing: Iterable<{
    id: string;
    name: string;
    aliases?: readonly string[] | string | null | undefined;
  }>,
  artistNames: Iterable<string>,
  createId: () => string,
): Map<string, ResolvedArtistName> {
  const byName = new Map<string, string>();
  const byAlias = new Map<string, string | null>();
  for (const artist of existing) {
    byName.set(artistNameKey(artist.name), artist.id);
    for (const alias of parseAliases(artist.aliases)) {
      const aliasKey = artistNameKey(alias);
      if (!aliasKey) {
        continue;
      }
      const prior = byAlias.get(aliasKey);
      if (prior === undefined) {
        byAlias.set(aliasKey, artist.id);
      } else if (prior !== artist.id) {
        // Two artists share this alias: leave it ambiguous rather than guessing.
        byAlias.set(aliasKey, null);
      }
    }
  }
  const resolved = new Map<string, ResolvedArtistName>();
  for (const name of artistNames) {
    if (!resolved.has(name)) {
      const key = artistNameKey(name);
      const exactId = byName.get(key);
      if (exactId !== undefined) {
        resolved.set(name, {
          id: exactId,
          creditedAs: null,
        });
        continue;
      }
      const aliasId = byAlias.get(key);
      if (aliasId) {
        const trimmed = name.trim();
        resolved.set(name, {
          id: aliasId,
          creditedAs: trimmed || null,
        });
        continue;
      }
      const id = createId();
      byName.set(key, id);
      resolved.set(name, {
        id,
        creditedAs: null,
      });
    }
  }
  return resolved;
}

/** Resolves artist names against the artists in the library. */
export function resolveLibraryArtistNames(
  lib: LibraryDurableObject,
  artistNames: Iterable<string>,
): Map<string, ResolvedArtistName> {
  const existing = listArtistNames.runSync(lib.sql);
  return resolveArtistNames(existing, artistNames, uuidV7);
}
