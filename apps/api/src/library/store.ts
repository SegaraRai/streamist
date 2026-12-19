import type { LibraryDurableObject } from "./durable-object.ts";
import bumpRevision from "./queries/store/bump-revision.sql";
import getRevision from "./queries/store/get-revision.sql";
import setRevision from "./queries/store/set-revision.sql";

export { migrate } from "./migrate.ts";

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
