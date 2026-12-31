import type { LibraryChanges, LibraryChangesRequest } from "@streamist/core/api";
import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";
import type { LibrarySqlExtras } from "@streamist/core/library-sql";
import { LIMITS } from "@streamist/core/limits";
import { packIds } from "@streamist/core/playback";

import { sha256 } from "../utils.ts";
import { refreshAlbumAnalyses } from "./analysis.ts";
import { ENTRIES_AT_ONCE, fittingAtOnce } from "./contents.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { publicEntitiesByIds, readSqlExtras } from "./public-library.ts";
import getLatestChange from "./queries/changes/get-latest-change.sql";
import listChanges from "./queries/changes/list-changes.sql";
import { LibraryScope, visibleEntities, withVisibleEntries } from "./scope.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";

/** Maximum entities per response (RPC limit is 32 MiB; each entity is ~2 KB). */
export const COPY_STEP = 500;

/** Maximum playlists requested per batch by a managed-profile replica; see `ENTRIES_AT_ONCE`. */
const PLAYLISTS_PER_REQUEST = ENTRIES_AT_ONCE / LIMITS.playlistTracks;

/** Larger batch size for device sync: responses are streamed and request count is rate-limited. */
const DEVICE_STEP = 2_000;

/** Bump when the public entity schema changes to force native apps to perform a full resync. */
const DEVICE_COPY_VERSION = 2;

/** Sync cursor representing a replica's current position. */
export interface CopyPosition {
  /** Sequence number of the last applied change. */
  cursor: number;
  /** Library revision this replica is fully synced to, or 0 if incomplete. */
  revision: number;
}

export interface CopiedEntity {
  entity: PublicLibraryEntity;
  extras: LibrarySqlExtras | undefined;
}

export type CopyStep =
  /** Incremental changes for the full library. */
  | {
      kind: "changes";
      entities: CopiedEntity[];
      /** Keys of deleted entities. */
      gone: string[];
      position: CopyPosition;
      more: boolean;
    }
  /**
   * Visible snapshot for a managed profile. Because visibility rules and album tags can alter
   * visibility without modifying entities themselves, replicas diff their full entity set.
   */
  | {
      kind: "visible";
      visible: { key: string; id: string; changed: boolean }[];
      position: CopyPosition;
    }
  | {
      kind: "unchanged";
    };

function copied(lib: LibraryDurableObject, ids: readonly string[]): CopiedEntity[] {
  const extras = readSqlExtras(lib, ids);
  return publicEntitiesByIds(lib, ids).map((entity) => ({
    entity,
    extras: extras[entity.id],
  }));
}

/** Returns the next batch of full-library changes and the updated cursor. */
function changesAfter(lib: LibraryDurableObject, cursor: number, limit = COPY_STEP) {
  const rows = listChanges.runSync(lib.sql, {
    after: cursor,
    limit,
  });
  return rows.slice(0, fittingAtOnce(rows.map(({ entries }) => entries)));
}

/** Returns the next sync step for a replica at `position`. */
export function copyStep(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  { cursor, revision: copiedRevision }: CopyPosition,
): CopyStep {
  // Measuring albums may record changes.
  refreshAlbumAnalyses(lib);
  const revision = currentRevision(lib);
  const { seq: latest } = getLatestChange.runSync(lib.sql);
  if (cursor === latest && copiedRevision === revision) {
    return { kind: "unchanged" };
  }
  const scope = new LibraryScope(lib, caller);
  if (!scope.isOwner) {
    return {
      kind: "visible",
      visible: visibleEntities(scope).map(({ type, id, seq }) => ({
        key: `${type}:${id}`,
        id,
        changed: seq > cursor,
      })),
      position: {
        cursor: latest,
        revision,
      },
    };
  }
  const step = changesAfter(lib, cursor);
  const end = step.at(-1)?.seq ?? latest;
  const entities = copied(
    lib,
    step.flatMap(({ id, deleted }) => (deleted ? [] : [id])),
  );
  const found = new Set<string>(entities.map(({ entity }) => entity.id));
  return {
    kind: "changes",
    entities,
    gone: step.flatMap(({ type, id }) => (type && !found.has(id) ? [`${type}:${id}`] : [])),
    position: { cursor: end, revision },
    more: end < latest,
  };
}

/**
 * Returns entities requested by a managed-profile replica from a previous `copyStep`. Playlists
 * are filtered to tracks visible to the profile.
 */
export function copyEntities(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  ids: readonly string[],
): {
  entities: CopiedEntity[];
  revision: number;
} {
  const entities = copied(lib, ids);
  withVisibleEntries(
    new LibraryScope(lib, caller),
    entities.map(({ entity }) => entity),
  );
  return {
    entities,
    revision: currentRevision(lib),
  };
}

/** Chunks a managed-profile replica's requested entity IDs into batches within `copyEntities` limits. */
export function copyRequests<T extends { key: string }>(wanted: readonly T[]): T[][] {
  const playlistPrefix = entityKey("playlist", "");
  const chunks = (items: readonly T[], size: number) =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
      items.slice(index * size, (index + 1) * size),
    );
  const isPlaylist = ({ key }: T) => key.startsWith(playlistPrefix);
  return [
    ...chunks(
      wanted.filter((item) => !isPlaylist(item)),
      COPY_STEP,
    ),
    ...chunks(wanted.filter(isPlaylist), PLAYLISTS_PER_REQUEST),
  ];
}

/** Returns the next sync step for a device replica storing public entities. */
export async function deviceStep(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  /** Distinguishes this library instance from others (e.g. a library replaced by a restored backup). */
  library: string,
  request: LibraryChangesRequest,
): Promise<LibraryChanges> {
  const copy = `${String(DEVICE_COPY_VERSION)}:${library}`;
  const restart = request.copy !== copy;
  const { cursor, revision, seen } = restart ? { cursor: 0, revision: 0, seen: "" } : request;
  // Measuring albums may record changes.
  refreshAlbumAnalyses(lib);
  const { seq: latest } = getLatestChange.runSync(lib.sql);
  const answer: LibraryChanges = {
    copy,
    restart,
    cursor: latest,
    revision: currentRevision(lib),
    more: false,
    entities: [],
    deleted: [],
    visible: null,
  };
  const current = cursor === latest && revision === answer.revision;
  const scope = new LibraryScope(lib, caller);
  if (!scope.isOwner) {
    // Visibility rules can change without modifying library data.
    const rules = `${String(scope.profile.policyRevision)}:`;
    if (current && seen.startsWith(rules)) {
      return answer;
    }
    const visible = visibleEntities(scope).toSorted((left, right) => (left.id < right.id ? -1 : 1));
    const ids = packIds(visible.map(({ id }) => id));
    const now = rules + (await sha256(ids));
    const same = now.slice(rules.length) === seen.slice(seen.indexOf(":") + 1);
    return {
      ...answer,
      visible: {
        seen: now,
        ids: same ? null : ids,
        changed: visible.flatMap(({ type, id, seq }) =>
          // Visible playlist tracks also depend on profile visibility rules.
          seq > cursor || (!same && type === "playlist") ? [id] : [],
        ),
      },
    };
  }
  if (current) {
    return answer;
  }
  const step = changesAfter(lib, cursor, DEVICE_STEP);
  const entities = publicEntitiesByIds(
    lib,
    step.flatMap(({ id, deleted }) => (deleted ? [] : [id])),
  );
  const found = new Set<string>(entities.map(({ id }) => id));
  const end = step.at(-1)?.seq ?? latest;
  return {
    ...answer,
    cursor: end,
    more: end < latest,
    entities,
    deleted: step.flatMap(({ id }) => (found.has(id) ? [] : [id])),
  };
}
