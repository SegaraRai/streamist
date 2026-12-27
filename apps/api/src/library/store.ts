import type { LibraryDurableObject } from "./durable-object.ts";
import bumpRevision from "./queries/store/bump-revision.sql";
import getOwner from "./queries/store/get-owner.sql";
import getRevision from "./queries/store/get-revision.sql";
import setOwner from "./queries/store/set-owner.sql";
import setRevision from "./queries/store/set-revision.sql";

export function currentRevision(lib: LibraryDurableObject): number {
  return getRevision.runSync(lib.sql)?.revision ?? 0;
}

/** Updates the stored library revision and schedules a client change notification. */
export function setLibraryRevision(lib: LibraryDurableObject, revision: number, now = Date.now()) {
  setRevision.runSync(lib.sql, {
    revision,
    now,
  });
  lib.announceChange();
}

export function bumpLibraryRevision(lib: LibraryDurableObject, now = Date.now()): void {
  bumpRevision.runSync(lib.sql, {
    now,
  });
  lib.publicSnapshotCache = null;
  lib.deliveredSnapshotCache = null;
  lib.announceChange();
}

/** Returns the owning user ID for this library, or null if no entities have been stored yet. */
export function libraryOwner(lib: LibraryDurableObject): string | null {
  return getOwner.runSync(lib.sql)?.owner_id ?? null;
}

/** Verifies `userId` matches the library owner, binding ownership on the first persisted entity. */
export function assertLibraryOwner(lib: LibraryDurableObject, userId: string): void {
  const owner = libraryOwner(lib);
  if (owner === null) {
    setOwner.runSync(lib.sql, { ownerId: userId });
  } else if (owner !== userId) {
    throw new Error("The entity belongs to another account than the library");
  }
}
