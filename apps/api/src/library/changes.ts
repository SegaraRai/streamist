import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";
import type { LibrarySqlExtras } from "@streamist/core/library-sql";

import { refreshAlbumAnalyses } from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { requestedProfile } from "./profiles.ts";
import { publicEntitiesByIds, readSqlExtras } from "./public-library.ts";
import getLatestChange from "./queries/changes/get-latest-change.sql";
import listChanges from "./queries/changes/list-changes.sql";
import { currentRevision } from "./store.ts";
import type { LibraryCaller } from "./types.ts";
import { visibleEntities, visiblePlaylistTracks } from "./visibility.ts";

/** Entities in one answer; RPC takes 32 MiB, and one is about 2 KB. */
export const COPY_STEP = 500;

/** Playlists in one answer: one of 10,000 tracks is about 1 MB. */
const PLAYLISTS_PER_STEP = 10;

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
  return publicEntitiesByIds(lib, ids).map((entity) => ({ entity, extras: extras[entity.id] }));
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
  const profile = requestedProfile(lib, caller);
  if (profile.kind === "managed") {
    return {
      kind: "visible",
      visible: visibleEntities(lib, profile).map(({ type, id, seq }) => ({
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
  const rows = listChanges.runSync(lib.sql, {
    after: cursor,
    limit: COPY_STEP,
  });
  const tenth = rows.filter(({ type }) => type === "playlist")[PLAYLISTS_PER_STEP - 1];
  const step = tenth ? rows.filter(({ seq }) => seq <= tenth.seq) : rows;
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
  const profile = requestedProfile(lib, caller);
  const entities = copied(lib, ids);
  const playlists = entities.flatMap(({ entity }) =>
    entity.entityType === "playlist" ? [entity] : [],
  );
  if (profile.kind === "managed" && playlists.length > 0) {
    const visible = visiblePlaylistTracks(
      lib,
      profile,
      playlists.map(({ id }) => id),
    );
    for (const playlist of playlists) {
      playlist.entries = playlist.entries.filter(({ trackId }) => visible.has(trackId));
    }
  }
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
    ...chunks(wanted.filter(isPlaylist), PLAYLISTS_PER_STEP),
  ];
}
