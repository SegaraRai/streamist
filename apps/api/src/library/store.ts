import type { LibraryDurableObject } from "./durable-object.ts";
import bumpRevision from "./queries/store/bump-revision.sql";
import getOwner from "./queries/store/get-owner.sql";
import getRevision from "./queries/store/get-revision.sql";
import setOwner from "./queries/store/set-owner.sql";
import setRevision from "./queries/store/set-revision.sql";

export function currentRevision(lib: LibraryDurableObject): number {
  return getRevision.runSync(lib.sql)?.revision ?? 0;
}

/** Records the library's new revision; the account's open pages hear of it. */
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

/** The account the library belongs to, or null while nothing was ever stored in it. */
export function libraryOwner(lib: LibraryDurableObject): string | null {
  return getOwner.runSync(lib.sql)?.owner_id ?? null;
}

/** Refuses what belongs to another account; the first entity stored tells whose the library is. */
export function assertLibraryOwner(lib: LibraryDurableObject, userId: string): void {
  const owner = libraryOwner(lib);
  if (owner === null) {
    setOwner.runSync(lib.sql, { ownerId: userId });
  } else if (owner !== userId) {
    throw new Error("The entity belongs to another account than the library");
  }
}
