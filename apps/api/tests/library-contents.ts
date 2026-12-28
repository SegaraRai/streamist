import { contextTracksOf, libraryIndexOf, type LibraryView } from "@streamist/core/library-part";

import { readTrackAnalysis } from "../src/library/analysis.ts";
import type { LibraryDurableObject } from "../src/library/durable-object.ts";
import { activeEntities } from "../src/library/entities.ts";
import { libraryPart } from "../src/library/parts.ts";
import { projectedLibrary } from "../src/library/profiles.ts";
import {
  publicLibrarySnapshot,
  readSqlExtras,
  readTrackDetails,
} from "../src/library/public-library.ts";
import { LibraryScope } from "../src/library/scope.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data } from "./library-fixtures.ts";

/** Number of albums sampled for page/archive checks (reading all albums would be too slow). */
const SAMPLED_ALBUMS = 20;

/** Deeply sorts object keys and strips undefined properties for deterministic comparison. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, nested]) => nested !== undefined)
        .toSorted(([left], [right]) => (left < right ? -1 : 1))
        .map(([key, nested]) => [key, canonical(nested)]),
    );
  }
  return value;
}

/** Every `/media/...` path a value names. */
function mediaPaths(value: unknown): string[] {
  if (typeof value === "string") {
    return value.startsWith("/media/") ? [value] : [];
  }
  return value && typeof value === "object" ? Object.values(value).flatMap(mediaPaths) : [];
}

const byId = <T extends { id: string }>(entities: readonly T[]) =>
  entities.toSorted((left, right) => (left.id < right.id ? -1 : 1));

/**
 * Yields all API-visible library outputs as deterministic `[key, canonicalValue]` pairs without
 * reading SQL tables directly, enabling schema-migration equivalence tests.
 */
export async function* libraryContents(
  library: LibraryDurableObject,
  owner: LibraryCaller,
): AsyncGenerator<[key: string, value: unknown]> {
  for await (const [key, value] of read(library, owner)) {
    yield [key, canonical(value)];
  }
}

async function* read(
  library: LibraryDurableObject,
  owner: LibraryCaller,
): AsyncGenerator<[string, unknown]> {
  const { sourceBytes, variantBytes, entities: counts } = data(library.usage());
  yield ["usage", { sourceBytes, variantBytes, counts }];
  for (const entity of byId(activeEntities(library))) {
    yield [`stored ${entity.entityType} ${entity.id}`, entity];
  }

  const entities = byId(publicLibrarySnapshot(library).entities);
  for (const entity of entities) {
    yield [`public ${entity.entityType} ${entity.id}`, entity];
  }
  const trackIds = entities.flatMap(({ entityType, id }) => (entityType === "track" ? [id] : []));
  for (const id of trackIds) {
    // The analysis below holds the signal too.
    const { signal: _signal, ...texts } = readSqlExtras(library, [id])[id]!.track!;
    yield [
      `track ${id}`,
      {
        details: data(readTrackDetails(library, id)),
        texts,
        analysis: data(readTrackAnalysis(library, id)),
      },
    ];
  }
  yield ["order of all tracks", contextTracksOf(libraryIndexOf(entities))];

  const paths = [...new Set(mediaPaths(entities))].toSorted();
  for (let start = 0; start < paths.length; start += 100) {
    const { links } = data(
      library.mediaLinks(owner, {
        paths: paths.slice(start, start + 100),
      }),
    );
    for (const { path, ...link } of links) {
      yield [`media ${path}`, link];
    }
  }
  const albums = entities.filter(({ entityType }) => entityType === "album");
  const scope = new LibraryScope(library, owner);
  for (const { id } of albums.slice(0, SAMPLED_ALBUMS)) {
    const page = libraryPart(scope, `collection:${id}` as LibraryView);
    yield [`page of album ${id}`, { ...page, entities: byId(page.entities) }];
    const archive = library.mediaArchive(owner, {
      ids: [id],
      quality: "original",
    });
    yield [`archive of album ${id}`, archive];
  }

  for (const profile of byId(data(library.profiles(owner)).profiles)) {
    const seen = byId(projectedLibrary(library, profile));
    yield [
      `profile ${profile.id}`,
      {
        profile,
        rules: library.changeProfile(profile.id, { type: "rules" }),
        sees: seen.map(({ id }) => id),
        playlists: seen.filter(({ entityType }) => entityType === "playlist"),
      },
    ];
  }
  for (const entry of data(library.trash(owner)).entries) {
    yield [`trash ${entry.id}`, { entry, originals: library.trashOriginals(owner, entry.id) }];
  }

  const revision = library.revision();
  yield ["last changes", library.sync(owner, { after: Math.max(0, revision - 10) })];
  yield ["check", data(await library.repair(false, owner.userId))];
}
