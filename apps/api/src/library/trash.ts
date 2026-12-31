import { discRenumbering, entityKey, type Entity } from "@streamist/core/library";
import {
  TRASH_RESTORE_REQUIRES,
  TRASH_RETENTION_DAYS,
  type TrashEntry,
} from "@streamist/core/maintenance";
import {
  replaceCredits,
  type LibraryCommand,
  type PlannedEntityWrite,
} from "@streamist/core/management";

import { safeName, type ArchiveFile, type ArchivePlan } from "../media/archive-plan.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys } from "./entities.ts";
import { enqueueObjectDeletion, entityWriter } from "./entity-writes.ts";
import deleteTrashObjects from "./queries/trash/delete-trash-objects.sql";
import deleteTrash from "./queries/trash/delete-trash.sql";
import getActive from "./queries/trash/get-active.sql";
import getNextPurge from "./queries/trash/get-next-purge.sql";
import getSourceFileTags from "./queries/trash/get-source-file-tags.sql";
import getUsage from "./queries/trash/get-usage.sql";
import hasTrashObject from "./queries/trash/has-trash-object.sql";
import insertTrashObject from "./queries/trash/insert-trash-object.sql";
import insertTrash from "./queries/trash/insert-trash.sql";
import isEntityLive from "./queries/trash/is-entity-live.sql";
import isImageRoleTaken from "./queries/trash/is-image-role-taken.sql";
import listActive from "./queries/trash/list-active.sql";
import listAllIds from "./queries/trash/list-all-ids.sql";
import listDueIds from "./queries/trash/list-due-ids.sql";
import listOtherSnapshots from "./queries/trash/list-other-snapshots.sql";
import listTrashObjects from "./queries/trash/list-trash-objects.sql";
import listVisibilityRules from "./queries/trash/list-visibility-rules.sql";
import restoreSourceFileTags from "./queries/trash/restore-source-file-tags.sql";
import restoreVisibilityRule from "./queries/trash/restore-visibility-rule.sql";
import { mergedDiscNumbers, mergedInto } from "./redirects.ts";
import { fail, ok, type LibraryResult } from "./result.ts";

const TRASH_RETENTION_MILLIS = TRASH_RETENTION_DAYS * 24 * 60 * 60_000;

type TrashKind = TrashEntry["kind"];
type DeleteCommand = Extract<LibraryCommand, { type: `${TrashKind}.delete` }>;

/** The commands whose deletions go to the trash: every delete a person or an agent asks for. */
function trashedSubject(command: LibraryCommand): { kind: TrashKind; id: string } | null {
  switch (command.type) {
    case "track.delete":
      return {
        kind: "track",
        id: command.trackId,
      };
    case "album.delete":
      return {
        kind: "album",
        id: command.albumId,
      };
    case "artist.delete":
      return {
        kind: "artist",
        id: command.artistId,
      };
    case "playlist.delete":
      return {
        kind: "playlist",
        id: command.playlistId,
      };
    case "image.delete":
      return {
        kind: "image",
        id: command.imageId,
      };
    case "attachment.delete":
      return {
        kind: "attachment",
        id: command.attachmentId,
      };
    case "tag.delete":
      return {
        kind: "tag",
        id: command.tagId,
      };
    default:
      return null;
  }
}

export function isTrashedCommand(command: LibraryCommand): command is DeleteCommand {
  return trashedSubject(command) !== null;
}

/**
 * Metadata captured alongside deleted entities so restore can reconstruct removed relations
 * (playlist entries, taggings, visibility rules, and raw source tags).
 */
type PlaylistEntry = Extract<Entity, { entityType: "playlist" }>["entries"][number];
type TagId = Extract<Entity, { entityType: "tag" }>["id"];

interface TrashSnapshot {
  /** Deleted entity snapshots at the time of deletion. */
  entities: Entity[];
  /** Playlist entries removed from surviving playlists, with their original indices. */
  playlistEntries: { playlistId: string; entry: PlaylistEntry; index: number }[];
  /** Tag associations removed from surviving albums and tracks. */
  taggings: { entityType: "album" | "track"; entityId: string; tagId: TagId }[];
  rules: { profileId: string; subjectType: string; subjectId: string; effect: string }[];
  sourceFileTags: { sourceFileId: string; tags: string }[];
}

function entityName(entity: Entity | undefined): string {
  if (!entity) {
    return "";
  }
  if ("title" in entity && typeof entity.title === "string") {
    return entity.title;
  }
  if ("name" in entity && typeof entity.name === "string") {
    return entity.name;
  }
  return "";
}

/**
 * Snapshots entities about to be deleted into the trash so they can be restored until `purge_at`.
 * Runs inside the delete command's transaction before writes; R2 objects are retained until purged.
 */
export function recordTrash(
  lib: LibraryDurableObject,
  commandId: string,
  command: DeleteCommand,
  writes: readonly PlannedEntityWrite[],
  now = Date.now(),
): void {
  const subject = trashedSubject(command)!;
  const deletes = writes.filter(
    (write): write is Extract<PlannedEntityWrite, { type: "delete" }> => write.type === "delete",
  );
  const puts = writes.filter(
    (write): write is Extract<PlannedEntityWrite, { type: "put" }> => write.type === "put",
  );
  const entities = entitiesByKeys(
    lib,
    deletes.map(({ entityType, entityId }) => ({
      entityType,
      entityId,
    })),
  );
  const before = new Map(
    entitiesByKeys(
      lib,
      puts.map(({ entity }) => ({
        entityType: entity.entityType,
        entityId: entity.id,
      })),
    ).map((entity) => [entityKey(entity.entityType, entity.id), entity]),
  );
  const playlistEntries: TrashSnapshot["playlistEntries"] = [];
  const taggings: TrashSnapshot["taggings"] = [];
  for (const { entity: after } of puts) {
    const prior = before.get(entityKey(after.entityType, after.id));
    if (prior?.entityType === "playlist" && after.entityType === "playlist") {
      const kept = new Set(after.entries.map(({ id }) => id));
      prior.entries.forEach((entry, index) => {
        if (!kept.has(entry.id)) {
          playlistEntries.push({
            playlistId: prior.id,
            entry: {
              id: entry.id,
              trackId: entry.trackId,
            },
            index,
          });
        }
      });
    } else if (
      (prior?.entityType === "album" && after.entityType === "album") ||
      (prior?.entityType === "track" && after.entityType === "track")
    ) {
      const kept = new Set<string>(after.tagIds);
      for (const tagId of prior.tagIds) {
        if (!kept.has(tagId)) {
          taggings.push({
            entityType: prior.entityType,
            entityId: prior.id,
            tagId,
          });
        }
      }
    }
  }
  const subjects = deletes.filter(({ entityType }) =>
    ["album", "track", "playlist", "tag"].includes(entityType),
  );
  const rules = subjects.flatMap(({ entityType, entityId }) =>
    listVisibilityRules
      .runSync(lib.sql, {
        subjectType: entityType,
        subjectId: entityId,
      })
      .map((row) => ({
        profileId: row.profile_id,
        subjectType: entityType,
        subjectId: entityId,
        effect: row.effect,
      })),
  );
  const sourceFileTags = deletes
    .filter(({ entityType }) => entityType === "sourceFile")
    .flatMap(({ entityId }) => {
      const row = getSourceFileTags.runSync(lib.sql, {
        sourceFileId: entityId,
      });
      return row
        ? [
            {
              sourceFileId: entityId,
              tags: row.tags,
            },
          ]
        : [];
    });
  const objectKeys = [
    ...new Set(deletes.flatMap(({ objectKey }) => (objectKey ? [objectKey] : []))),
  ];
  const sizes = new Map(
    entities.flatMap((entity) =>
      "objectKey" in entity && entity.objectKey ? [[entity.objectKey, entity.byteSize]] : [],
    ),
  );
  const byteSize = objectKeys.reduce((sum, objectKey) => sum + (sizes.get(objectKey) ?? 0), 0);
  const snapshot: TrashSnapshot = {
    entities,
    playlistEntries,
    taggings,
    rules,
    sourceFileTags,
  };
  insertTrash.runSync(lib.sql, {
    trashId: commandId,
    kind: subject.kind,
    subjectId: subject.id,
    name: entityName(
      entities.find(({ entityType, id }) => entityType === subject.kind && id === subject.id),
    ),
    trackCount: entities.filter(({ entityType }) => entityType === "track").length,
    imageCount: entities.filter(({ entityType }) => entityType === "image").length,
    byteSize,
    deletedAt: now,
    purgeAt: now + TRASH_RETENTION_MILLIS,
    snapshot: JSON.stringify(snapshot),
  });
  for (const objectKey of objectKeys) {
    insertTrashObject.runSync(lib.sql, {
      trashId: commandId,
      objectKey,
    });
  }
}

/** Lists restorable trash entries, newest first. */
export function listTrash(lib: LibraryDurableObject, now = Date.now()) {
  const entries = listActive
    .runSync(lib.sql, {
      now,
    })
    .map((row): TrashEntry => ({
      id: row.trash_id,
      kind: row.kind as TrashKind,
      name: row.name,
      trackCount: row.track_count,
      imageCount: row.image_count,
      byteSize: row.byte_size,
      deletedAt: new Date(row.deleted_at).toISOString(),
      purgeAt: new Date(row.purge_at).toISOString(),
    }));
  return ok({
    entries,
  });
}

/** Returns the total count and retained byte size of active trash entries. */
export function trashUsage(lib: LibraryDurableObject): {
  entries: number;
  bytes: number;
} {
  const row = getUsage.runSync(lib.sql);
  return {
    entries: row?.entries ?? 0,
    bytes: row?.bytes ?? 0,
  };
}

/** Returns whether any trash entry still references `objectKey`. */
export function objectIsInTrash(lib: LibraryDurableObject, objectKey: string): boolean {
  return (
    hasTrashObject.runSync(lib.sql, {
      objectKey,
    }) !== null
  );
}

/** Returns the earliest `purge_at` timestamp (ms) among active trash entries, or null if empty. */
export function nextTrashPurge(lib: LibraryDurableObject): number | null {
  return getNextPurge.runSync(lib.sql)?.at ?? null;
}

/**
 * Permanently purges matching trash entries and queues their R2 objects for deletion.
 * Returns the number of entries purged.
 */
export function purgeTrash(
  lib: LibraryDurableObject,
  which: { ids: readonly string[] } | { all: true } | { dueBy: number },
): number {
  const ids =
    "ids" in which
      ? which.ids
      : ("all" in which
          ? listAllIds.runSync(lib.sql)
          : listDueIds.runSync(lib.sql, {
              dueBy: which.dueBy,
            })
        ).map(({ trash_id }) => trash_id);
  let purged = 0;
  const now = Date.now();
  lib.ctx.storage.transactionSync(() => {
    for (const trashId of ids) {
      const objects = listTrashObjects.runSync(lib.sql, {
        trashId,
      });
      deleteTrashObjects.runSync(lib.sql, {
        trashId,
      });
      const removed = deleteTrash.runSync(lib.sql, {
        trashId,
      });
      if (!removed) {
        continue;
      }
      purged += 1;
      for (const { object_key } of objects) {
        enqueueObjectDeletion(lib, object_key, "entity_deleted", now);
      }
    }
  });
  return purged;
}

/** Topological restoration priority ensuring parent entities are inserted before dependents. */
const RESTORE_ORDER: Record<Entity["entityType"], number> = {
  user: 0,
  artist: 0,
  tag: 0,
  album: 1,
  source: 1,
  sourceFile: 2,
  track: 3,
  playlist: 4,
  audioVariant: 4,
  image: 4,
  attachment: 4,
  imageVariant: 5,
};

function isLive(lib: LibraryDurableObject, entityType: string, entityId: string): boolean {
  return (
    isEntityLive.runSync(lib.sql, {
      entityType,
      entityId,
    }) !== null
  );
}

/** Returns parent entities that must exist before `entity` can be restored. */
function requiredEntities(entity: Entity): {
  entityType: string;
  entityId: string;
}[] {
  switch (entity.entityType) {
    case "track":
      return [
        {
          entityType: "album",
          entityId: entity.albumId,
        },
        ...entity.credits.map(({ artistId }) => ({
          entityType: "artist",
          entityId: artistId,
        })),
      ];
    case "album":
      return entity.credits.map(({ artistId }) => ({
        entityType: "artist",
        entityId: artistId,
      }));
    case "image":
      return [
        {
          entityType: entity.owner.type,
          entityId: entity.owner.id,
        },
      ];
    case "attachment":
      return [
        {
          entityType: "album",
          entityId: entity.albumId,
        },
      ];
    case "audioVariant":
      return [
        {
          entityType: "track",
          entityId: entity.trackId,
        },
      ];
    case "imageVariant":
      return [
        {
          entityType: "image",
          entityId: entity.imageId,
        },
      ];
    default:
      return [];
  }
}

/**
 * Points `entity` at the artists and albums that its own were merged into while it was in the
 * trash. References that `present` finds, or that were not merged, stay as they are.
 */
function withMergedParents(
  lib: LibraryDurableObject,
  entity: Entity,
  present: (entityType: string, entityId: string) => boolean,
): Entity {
  const current = <Id extends string>(entityType: "artist" | "album", id: Id): Id =>
    present(entityType, id) ? id : ((mergedInto(lib, entityType, id) as Id | null) ?? id);
  const credited = <T extends Extract<Entity, { entityType: "album" | "track" }>>(work: T): T => ({
    ...work,
    credits: replaceCredits(work.credits, (credit) => {
      const artistId = current("artist", credit.artistId);
      return artistId === credit.artistId
        ? null
        : [
            {
              ...credit,
              artistId,
            },
          ];
    }),
  });
  switch (entity.entityType) {
    case "album":
      return credited(entity);
    case "track": {
      const albumId = current("album", entity.albumId);
      return {
        ...credited(entity),
        albumId,
        discNumber:
          albumId === entity.albumId
            ? entity.discNumber
            : discRenumbering(mergedDiscNumbers(lib, entity.albumId))(entity.discNumber),
      };
    }
    case "attachment":
      return {
        ...entity,
        albumId: current("album", entity.albumId),
      };
    case "image":
      switch (entity.owner.type) {
        case "album":
          return {
            ...entity,
            owner: {
              type: "album",
              id: current("album", entity.owner.id),
            },
          };
        case "artist":
          return {
            ...entity,
            owner: {
              type: "artist",
              id: current("artist", entity.owner.id),
            },
          };
        default:
          return entity;
      }
    default:
      return entity;
  }
}

/** Returns the sourceFile ID referenced by `entity` (or the CUE sheet ID for an audio sourceFile). */
function originalOf(entity: Entity): string | null {
  switch (entity.entityType) {
    case "track":
    case "image":
    case "attachment":
      return entity.sourceFileId;
    case "sourceFile":
      return entity.cueSheetFileId;
    default:
      return null;
  }
}

/**
 * Collects shared source files (and CUE sheets) needed by `restoring` that were snapshotted in
 * other trash entries when the last referencing track was deleted.
 */
function sharedSourceFiles(
  lib: LibraryDurableObject,
  restoring: readonly Entity[],
  trashId: string,
): Pick<TrashSnapshot, "entities" | "sourceFileTags"> {
  const found: Pick<TrashSnapshot, "entities" | "sourceFileTags"> = {
    entities: [],
    sourceFileTags: [],
  };
  const held = new Set<string>(
    restoring.flatMap((entity) => (entity.entityType === "sourceFile" ? [entity.id] : [])),
  );
  const wantedBy = (entities: readonly Entity[]) =>
    new Set<string>(
      entities.flatMap((entity) => {
        const id = originalOf(entity);
        return id && !held.has(id) && !isLive(lib, "sourceFile", id) ? [id] : [];
      }),
    );
  // An audio file restored from one trash snapshot may reference a CUE sheet deleted in another snapshot.
  for (let wanted = wantedBy(restoring); wanted.size > 0;) {
    const added: Entity[] = [];
    for (const other of listOtherSnapshots.runSync(lib.sql, {
      trashId,
      now: Date.now(),
    })) {
      const snapshot = JSON.parse(other.snapshot) as TrashSnapshot;
      for (const entity of snapshot.entities) {
        if (entity.entityType === "sourceFile" && wanted.delete(entity.id)) {
          held.add(entity.id);
          added.push(entity);
          found.sourceFileTags.push(
            ...snapshot.sourceFileTags.filter(({ sourceFileId }) => sourceFileId === entity.id),
          );
        }
      }
    }
    found.entities.push(...added);
    wanted = wantedBy(added);
  }
  return found;
}

/** Returns IDs of other trash entries containing any entity key in `keys`. */
function trashHolding(lib: LibraryDurableObject, keys: ReadonlySet<string>, except: string) {
  const holding: string[] = [];
  for (const row of listOtherSnapshots.runSync(lib.sql, {
    trashId: except,
    now: Date.now(),
  })) {
    const snapshot = JSON.parse(row.snapshot) as TrashSnapshot;
    if (snapshot.entities.some(({ entityType, id }) => keys.has(entityKey(entityType, id)))) {
      holding.push(row.trash_id);
    }
  }
  return holding;
}

/**
 * Restores a trash entry's entities and relations as synced changes and removes the entry from
 * trash. Fails with `restore_requires` if a required parent (e.g., a track's album) is missing.
 * Follows merges of its artists and albums, omits references to deleted tags/tracks, and clears image roles already claimed by another image.
 */
export function restoreTrash(
  lib: LibraryDurableObject,
  trashId: string,
): LibraryResult<{
  revision: number;
  restored: number;
}> {
  const row = getActive.runSync(lib.sql, {
    trashId,
    now: Date.now(),
  });
  if (!row) {
    return fail(404, "Trash entry not found");
  }
  const snapshot = JSON.parse(row.snapshot) as TrashSnapshot;
  let restoring = snapshot.entities.filter(({ entityType, id }) => !isLive(lib, entityType, id));
  // An original that tracks of several deletions shared went with the last of them; it comes back
  // with any of them. Its other deletion keeps it in the bucket until then.
  const sharedOriginals = sharedSourceFiles(lib, restoring, trashId);
  restoring.push(...sharedOriginals.entities);
  snapshot.sourceFileTags.push(...sharedOriginals.sourceFileTags);
  const restoringKeys = new Set(restoring.map(({ entityType, id }) => entityKey(entityType, id)));
  const present = (entityType: string, entityId: string) =>
    restoringKeys.has(entityKey(entityType, entityId)) || isLive(lib, entityType, entityId);
  restoring = restoring.map((entity) => withMergedParents(lib, entity, present));
  const missing = new Set(
    restoring.flatMap((entity) =>
      requiredEntities(entity).flatMap(({ entityType, entityId }) =>
        present(entityType, entityId) ? [] : [entityKey(entityType, entityId)],
      ),
    ),
  );
  if (missing.size > 0) {
    return {
      ok: false,
      status: 409,
      message: "Restore what this deletion belonged to first",
      code: TRASH_RESTORE_REQUIRES,
      requires: trashHolding(lib, missing, trashId),
    };
  }

  const writer = entityWriter(lib);
  const put = (entity: Entity) => {
    writer.write({
      type: "put",
      entity,
    });
  };
  const liveRoleTaken = (owner: { type: string; id: string }, role: string) =>
    isImageRoleTaken.runSync(lib.sql, {
      ownerId: owner.id,
      role,
    }) !== null;

  const revision = lib.ctx.storage.transactionSync(() => {
    for (const entity of restoring.toSorted(
      (left, right) => RESTORE_ORDER[left.entityType] - RESTORE_ORDER[right.entityType],
    )) {
      if (entity.entityType === "track" || entity.entityType === "album") {
        put({
          ...entity,
          tagIds: entity.tagIds.filter((tagId) => present("tag", tagId)),
        });
      } else if (entity.entityType === "playlist") {
        put({
          ...entity,
          entries: entity.entries.filter(({ trackId }) => present("track", trackId)),
        });
      } else if (entity.entityType === "image") {
        put({
          ...entity,
          role:
            entity.role !== null && liveRoleTaken(entity.owner, entity.role) ? null : entity.role,
        });
      } else if (entity.entityType === "sourceFile") {
        // The sheet may have been purged; the tracks hold the ranges it cut.
        put({
          ...entity,
          cueSheetFileId:
            entity.cueSheetFileId && present("sourceFile", entity.cueSheetFileId)
              ? entity.cueSheetFileId
              : null,
        });
      } else {
        put(entity);
      }
    }

    const playlists = new Map<string, Entity & { entityType: "playlist" }>();
    for (const { playlistId, entry, index } of snapshot.playlistEntries.toSorted(
      (left, right) => left.index - right.index,
    )) {
      const playlist =
        playlists.get(playlistId) ??
        entitiesByKeys(lib, [
          {
            entityType: "playlist",
            entityId: playlistId,
          },
        ])[0];
      if (
        playlist?.entityType !== "playlist" ||
        !isLive(lib, "track", entry.trackId) ||
        playlist.entries.some(({ id }) => id === entry.id)
      ) {
        continue;
      }
      const entries = [...playlist.entries];
      entries.splice(Math.min(index, entries.length), 0, entry);
      playlists.set(playlistId, {
        ...playlist,
        entries,
      });
    }
    playlists.forEach(put);

    const tagged = new Map<string, Entity & { entityType: "album" | "track" }>();
    for (const { entityType, entityId, tagId } of snapshot.taggings) {
      const target =
        tagged.get(entityKey(entityType, entityId)) ??
        entitiesByKeys(lib, [
          {
            entityType,
            entityId,
          },
        ])[0];
      if (
        (target?.entityType !== "album" && target?.entityType !== "track") ||
        !isLive(lib, "tag", tagId) ||
        target.tagIds.includes(tagId)
      ) {
        continue;
      }
      tagged.set(entityKey(entityType, entityId), {
        ...target,
        tagIds: [...target.tagIds, tagId],
      });
    }
    tagged.forEach(put);

    for (const rule of snapshot.rules) {
      restoreVisibilityRule.runSync(lib.sql, {
        subjectType: rule.subjectType,
        subjectId: rule.subjectId,
        effect: rule.effect,
        updatedAt: Date.now(),
        profileId: rule.profileId,
      });
    }
    for (const { sourceFileId, tags } of snapshot.sourceFileTags) {
      restoreSourceFileTags.runSync(lib.sql, {
        sourceFileId,
        tags,
      });
    }
    deleteTrashObjects.runSync(lib.sql, {
      trashId,
    });
    deleteTrash.runSync(lib.sql, {
      trashId,
    });
    return writer.finish();
  });
  return ok({
    revision,
    restored: restoring.length,
  });
}

/**
 * Plans a downloadable ZIP archive of uploaded original files retained by a trash entry (excluding
 * derived embedded pictures and transcoded variants) so users can rescue un-restorable items.
 * `missing` lists files lacking a recorded CRC-32.
 */
export function trashOriginals(
  lib: LibraryDurableObject,
  trashId: string,
): LibraryResult<ArchivePlan> {
  const row = getActive.runSync(lib.sql, {
    trashId,
    now: Date.now(),
  });
  if (!row) {
    return fail(404, "Trash entry not found");
  }
  const held = new Set(
    listTrashObjects
      .runSync(lib.sql, {
        trashId,
      })
      .map(({ object_key }) => object_key),
  );
  const snapshot = JSON.parse(row.snapshot) as TrashSnapshot;
  const files: ArchiveFile[] = [];
  const missing: string[] = [];
  const used = new Set<string>();
  for (const entity of snapshot.entities) {
    if (
      entity.entityType !== "sourceFile" ||
      entity.parentSourceFileId !== null ||
      !entity.objectKey ||
      !held.has(entity.objectKey)
    ) {
      continue;
    }
    if (entity.crc32 === null) {
      missing.push(entity.filename);
      continue;
    }
    const base = safeName(entity.filename);
    const dot = base.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
    let name = base;
    for (let copy = 2; used.has(name.toLowerCase()); copy += 1) {
      name = `${stem} (${String(copy)})${extension}`;
    }
    used.add(name.toLowerCase());
    files.push({
      name,
      objectKey: entity.objectKey,
      size: entity.byteSize,
      crc32: entity.crc32,
      modifiedAt: new Date(entity.createdAt),
    });
  }
  if (files.length === 0) {
    return fail(404, "There are no originals to download");
  }
  return ok({
    filename: `${safeName(row.name || row.kind)}.zip`,
    files,
    missing,
  });
}
