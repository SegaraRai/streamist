import type { EntityRedirectType } from "@streamist/core/api";
import { chainDiscNumbers, type DiscNumberChange } from "@streamist/core/library";

import type { LibraryDurableObject } from "./durable-object.ts";
import getEntityRedirect from "./queries/redirects/get-entity-redirect.sql";
import listAlbumRedirectsTo from "./queries/redirects/list-album-redirects-to.sql";
import pruneEntityRedirectsQuery from "./queries/redirects/prune-entity-redirects.sql";
import repointEntityRedirects from "./queries/redirects/repoint-entity-redirects.sql";
import setRedirectDiscNumbers from "./queries/redirects/set-redirect-disc-numbers.sql";
import upsertEntityRedirect from "./queries/redirects/upsert-entity-redirect.sql";
import { ok, type LibraryResult } from "./result.ts";
import { LibraryScope } from "./scope.ts";
import { entityExists } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** Cap stored merge redirects so the table stays bounded even over years of merges. */
const MAX_ENTITY_REDIRECTS = 10_000;

const parseDiscNumbers = (json: string) => JSON.parse(json) as DiscNumberChange[];

/**
 * Records that `sourceId` was merged into `targetId`, compressing any earlier redirects that
 * pointed to `sourceId` so lookups always take one hop. `discNumbers` are the disc numbers that an
 * album merge changed.
 */
export function recordEntityRedirect(
  lib: LibraryDurableObject,
  entityType: EntityRedirectType,
  sourceId: string,
  targetId: string,
  discNumbers: readonly DiscNumberChange[] = [],
): void {
  if (discNumbers.length > 0) {
    for (const earlier of listAlbumRedirectsTo.runSync(lib.sql, {
      targetId: sourceId,
    })) {
      setRedirectDiscNumbers.runSync(lib.sql, {
        sourceId: earlier.source_id,
        discNumbers: JSON.stringify(
          chainDiscNumbers(parseDiscNumbers(earlier.disc_numbers), discNumbers),
        ),
      });
    }
  }
  repointEntityRedirects.runSync(lib.sql, {
    entityType,
    sourceId,
    targetId,
  });
  upsertEntityRedirect.runSync(lib.sql, {
    entityType,
    sourceId,
    targetId,
    createdAt: Date.now(),
    discNumbers: JSON.stringify(discNumbers),
  });
  pruneEntityRedirects(lib);
}

export function pruneEntityRedirects(
  lib: LibraryDurableObject,
  limit = MAX_ENTITY_REDIRECTS,
): void {
  pruneEntityRedirectsQuery.runSync(lib.sql, {
    limit,
  });
}

/** Returns the entity that `sourceId` was merged into, or null if it was not merged. */
export function mergedInto(
  lib: LibraryDurableObject,
  entityType: EntityRedirectType,
  sourceId: string,
): string | null {
  return (
    getEntityRedirect.runSync(lib.sql, {
      entityType,
      sourceId,
    })?.target_id ?? null
  );
}

/** Returns the disc numbers that changed when the album `sourceId` was merged into another. */
export function mergedDiscNumbers(
  lib: LibraryDurableObject,
  sourceId: string,
): readonly DiscNumberChange[] {
  const redirect = getEntityRedirect.runSync(lib.sql, {
    entityType: "album",
    sourceId,
  });
  return redirect ? parseDiscNumbers(redirect.disc_numbers) : [];
}

/** Returns `id`, or the entity it was merged into when only that one still exists. */
export function survivingId<Id extends string>(
  lib: LibraryDurableObject,
  entityType: EntityRedirectType,
  id: Id,
): Id {
  if (entityExists(lib, entityType, id)) {
    return id;
  }
  const targetId = mergedInto(lib, entityType, id);
  return targetId && entityExists(lib, entityType, targetId) ? (targetId as Id) : id;
}

/** Applies {@link survivingId} to an image owner; playlists are never merged. */
export function survivingOwner<Owner extends { type: string; id: string }>(
  lib: LibraryDurableObject,
  owner: Owner,
): Owner {
  return owner.type === "album" || owner.type === "artist"
    ? {
        ...owner,
        id: survivingId(lib, owner.type, owner.id),
      }
    : owner;
}

export function resolveEntityRedirect(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  entityType: EntityRedirectType,
  sourceId: string,
): LibraryResult<{
  targetId: string | null;
}> {
  const row = getEntityRedirect.runSync(lib.sql, {
    entityType,
    sourceId,
  });
  const targetId = row?.target_id ?? null;
  if (!targetId || !entityExists(lib, entityType, targetId)) {
    return ok({
      targetId: null,
    });
  }
  if (!new LibraryScope(lib, caller).has(entityType, targetId)) {
    return ok({
      targetId: null,
    });
  }
  return ok({
    targetId,
  });
}
