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

/** Entities in one answer; RPC takes 32 MiB, and one is about 2 KB. */
export const COPY_STEP = 500;

/** Playlists that the copy of a managed profile asks for at once; see `ENTRIES_AT_ONCE`. */
const PLAYLISTS_PER_REQUEST = ENTRIES_AT_ONCE / LIMITS.playlistTracks;

/** Devices take more at once: answers to them are streams, and the number of requests is limited. */
const DEVICE_STEP = 2_000;

/** Raise it when what public entities hold changes; the native apps then copy the library again. */
const DEVICE_COPY_VERSION = 1;

/** How far a copy of the library has got. */
export interface CopyPosition {
  /** Number of the last change it holds. */
  cursor: number;
  /** Library revision it is complete for, or 0 while it is not. */
  revision: number;
}

export interface CopiedEntity {
  entity: PublicLibraryEntity;
  extras: LibrarySqlExtras | undefined;
}

export type CopyStep =
  /** The next changes of the whole library. */
  | {
      kind: "changes";
      entities: CopiedEntity[];
      /** Keys of entities that are no more. */
      gone: string[];
      position: CopyPosition;
      more: boolean;
    }
  /**
   * What a managed profile sees. Its rules and the tags of albums change that without changing the
   * entities themselves, so its copies compare everything they hold.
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

/** The next changes of the whole library, and how far they go. */
function changesAfter(lib: LibraryDurableObject, cursor: number, limit = COPY_STEP) {
  const rows = listChanges.runSync(lib.sql, {
    after: cursor,
    limit,
  });
  return rows.slice(0, fittingAtOnce(rows.map(({ entries }) => entries)));
}

/** Answers a copy of the library at `position` with what it has to do next. */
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
 * Returns entities for the copy of a managed profile, which asks for those that `copyStep` listed.
 * Playlists hold only the tracks that the profile sees.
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

/** Splits what the copy of a managed profile asks for into requests that `copyEntities` can answer. */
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

/** The same for a device, which keeps the public entities themselves. */
export async function deviceStep(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  /** Tells the library from others, such as the one that a restored backup replaced. */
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
    // Rules can change without the library doing so.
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
          // The tracks that a playlist shows depend on the rules too.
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
