import {
  EntitySchema,
  TRASH_RESTORE_REQUIRES,
  TRASH_RETENTION_DAYS,
  type Entity,
  type LibraryCommand,
  type PlannedEntityWrite,
  type TrashEntry,
} from "@streamist/core";

import { safeName, type ArchiveFile, type ArchivePlan } from "../media/archive-plan.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys, persistEntity } from "./entities.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";

const TRASH_RETENTION_MILLIS = TRASH_RETENTION_DAYS * 24 * 60 * 60_000;

type TrashKind = TrashEntry["kind"];
type DeleteCommand = Extract<LibraryCommand, { type: `${TrashKind}.delete` }>;

/** The commands whose deletions go to the trash: every delete a person or an agent asks for. */
function trashedSubject(command: LibraryCommand): { kind: TrashKind; id: string } | null {
  switch (command.type) {
    case "track.delete":
      return { kind: "track", id: command.trackId };
    case "album.delete":
      return { kind: "album", id: command.albumId };
    case "artist.delete":
      return { kind: "artist", id: command.artistId };
    case "playlist.delete":
      return { kind: "playlist", id: command.playlistId };
    case "image.delete":
      return { kind: "image", id: command.imageId };
    case "tag.delete":
      return { kind: "tag", id: command.tagId };
    default:
      return null;
  }
}

export function isTrashedCommand(command: LibraryCommand): command is DeleteCommand {
  return trashedSubject(command) !== null;
}

/**
 * What a restore needs beyond the deleted entities themselves: the rows the deletion removed
 * outside them, and what it took from entities that stayed.
 */
type PlaylistEntry = Extract<Entity, { entityType: "playlist" }>["entries"][number];
type TagId = Extract<Entity, { entityType: "tag" }>["id"];

interface TrashSnapshot {
  /** The deleted entities as they were. */
  entities: Entity[];
  /** Entries a track deletion took from playlists that stayed, at their former index. */
  playlistEntries: { playlistId: string; entry: PlaylistEntry; index: number }[];
  /** Tags a tag deletion took from albums and tracks. */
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

const key = (entityType: string, entityId: string) => `${entityType}:${entityId}`;

/**
 * Records in the trash what a delete command is about to delete, so that it can be restored. Runs
 * in the command's transaction before its writes. The objects of the deleted entities stay until
 * the entry is purged; the command must not queue them for deletion.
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
    ).map((entity) => [key(entity.entityType, entity.id), entity]),
  );
  const playlistEntries: TrashSnapshot["playlistEntries"] = [];
  const taggings: TrashSnapshot["taggings"] = [];
  for (const { entity: after } of puts) {
    const prior = before.get(key(after.entityType, after.id));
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
    [
      ...lib.sql.exec<{ profile_id: string; effect: string }>(
        `SELECT profile_id, effect FROM profile_visibility_rules
          WHERE subject_type = ? AND subject_id = ?`,
        entityType,
        entityId,
      ),
    ].map((row) => ({
      profileId: row.profile_id,
      subjectType: entityType,
      subjectId: entityId,
      effect: row.effect,
    })),
  );
  const sourceFileTags = deletes
    .filter(({ entityType }) => entityType === "sourceFile")
    .flatMap(({ entityId }) =>
      [
        ...lib.sql.exec<{ tags: string }>(
          "SELECT tags FROM source_file_tags WHERE source_file_id = ?",
          entityId,
        ),
      ].map(({ tags }) => ({
        sourceFileId: entityId,
        tags,
      })),
    );
  const objectKeys = [
    ...new Set(deletes.flatMap(({ objectKey }) => (objectKey ? [objectKey] : []))),
  ];
  const byteSize = objectKeys.reduce(
    (sum, objectKey) =>
      sum +
      ([
        ...lib.sql.exec<{ byte_size: number }>(
          "SELECT byte_size FROM media_blobs WHERE object_key = ?",
          objectKey,
        ),
      ][0]?.byte_size ?? 0),
    0,
  );
  const snapshot: TrashSnapshot = {
    entities,
    playlistEntries,
    taggings,
    rules,
    sourceFileTags,
  };
  lib.sql.exec(
    `INSERT INTO trash(
       trash_id, kind, subject_id, name, track_count, image_count, byte_size,
       deleted_at, purge_at, snapshot
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    commandId,
    subject.kind,
    subject.id,
    entityName(
      entities.find(({ entityType, id }) => entityType === subject.kind && id === subject.id),
    ),
    entities.filter(({ entityType }) => entityType === "track").length,
    entities.filter(({ entityType }) => entityType === "image").length,
    byteSize,
    now,
    now + TRASH_RETENTION_MILLIS,
    JSON.stringify(snapshot),
  );
  for (const objectKey of objectKeys) {
    lib.sql.exec(
      "INSERT INTO trash_objects(trash_id, object_key) VALUES (?, ?)",
      commandId,
      objectKey,
    );
  }
}

type TrashRow = {
  trash_id: string;
  kind: TrashKind;
  name: string;
  track_count: number;
  image_count: number;
  byte_size: number;
  deleted_at: number;
  purge_at: number;
};

/** The deletions that can still be restored, newest first. */
export function listTrash(lib: LibraryDurableObject, now = Date.now()) {
  const entries = [
    ...lib.sql.exec<TrashRow>(
      `SELECT trash_id, kind, name, track_count, image_count, byte_size, deleted_at, purge_at
         FROM trash WHERE purge_at > ?
        ORDER BY deleted_at DESC, trash_id DESC`,
      now,
    ),
  ].map((row): TrashEntry => ({
    id: row.trash_id,
    kind: row.kind,
    name: row.name,
    trackCount: row.track_count,
    imageCount: row.image_count,
    byteSize: row.byte_size,
    deletedAt: new Date(row.deleted_at).toISOString(),
    purgeAt: new Date(row.purge_at).toISOString(),
  }));
  return ok({ entries });
}

/** How many deletions the trash holds and the bytes they keep. */
export function trashUsage(lib: LibraryDurableObject): { entries: number; bytes: number } {
  const row = [
    ...lib.sql.exec<{ entries: number; bytes: number | null }>(
      "SELECT COUNT(*) AS entries, SUM(byte_size) AS bytes FROM trash",
    ),
  ][0];
  return { entries: row?.entries ?? 0, bytes: row?.bytes ?? 0 };
}

/** Whether a deletion in the trash still keeps the object. */
export function objectIsInTrash(lib: LibraryDurableObject, objectKey: string): boolean {
  return (
    [
      ...lib.sql.exec(
        "SELECT 1 AS present FROM trash_objects WHERE object_key = ? LIMIT 1",
        objectKey,
      ),
    ].length > 0
  );
}

/** When the next deletion in the trash is due to be purged. */
export function nextTrashPurge(lib: LibraryDurableObject): number | null {
  return (
    [...lib.sql.exec<{ at: number | null }>("SELECT MIN(purge_at) AS at FROM trash")][0]?.at ?? null
  );
}

/**
 * Purges deletions from the trash: their objects are queued for deletion, after which nothing can
 * bring them back. With no ids it purges those that are due. Returns how many it purged.
 */
export function purgeTrash(
  lib: LibraryDurableObject,
  which: { ids: readonly string[] } | { all: true } | { dueBy: number },
): number {
  const ids =
    "ids" in which
      ? which.ids
      : [
          ...lib.sql.exec<{ trash_id: string }>(
            "all" in which
              ? "SELECT trash_id FROM trash"
              : "SELECT trash_id FROM trash WHERE purge_at <= ?",
            ...("dueBy" in which ? [which.dueBy] : []),
          ),
        ].map(({ trash_id }) => trash_id);
  let purged = 0;
  const now = Date.now();
  lib.ctx.storage.transactionSync(() => {
    for (const trashId of ids) {
      const objects = [
        ...lib.sql.exec<{ object_key: string }>(
          "SELECT object_key FROM trash_objects WHERE trash_id = ?",
          trashId,
        ),
      ];
      lib.sql.exec("DELETE FROM trash_objects WHERE trash_id = ?", trashId);
      const removed = lib.sql.exec("DELETE FROM trash WHERE trash_id = ?", trashId);
      if (removed.rowsWritten === 0) {
        continue;
      }
      purged += 1;
      for (const { object_key } of objects) {
        lib.sql.exec(
          `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
           VALUES (?, 'entity_deleted', 0, ?)
           ON CONFLICT(object_key) DO UPDATE SET
             reason = excluded.reason, attempt = 0,
             next_attempt_at = excluded.next_attempt_at,
             lease_owner = NULL, lease_expires_at = NULL,
             last_error = NULL, completed_at = NULL`,
          object_key,
          now,
        );
      }
    }
  });
  return purged;
}

/** The order in which a restore puts entities back: what others name comes first. */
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
  imageVariant: 5,
};

function isLive(lib: LibraryDurableObject, entityType: string, entityId: string): boolean {
  return (
    [
      ...lib.sql.exec(
        `SELECT 1 AS present FROM entities
          WHERE entity_type = ? AND entity_id = ? AND deleted = 0`,
        entityType,
        entityId,
      ),
    ].length > 0
  );
}

/** The entities a deleted entity cannot be restored without. */
function requiredEntities(entity: Entity): { entityType: string; entityId: string }[] {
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
 * The originals that `restoring` uses which another deletion in the trash holds: one source file
 * can carry the tracks of a whole CUE sheet, and it goes with the last of them.
 */
function sharedSourceFiles(
  lib: LibraryDurableObject,
  restoring: readonly Entity[],
  trashId: string,
): Pick<TrashSnapshot, "entities" | "sourceFileTags"> {
  const restoringIds = new Set(
    restoring.flatMap((entity) => (entity.entityType === "sourceFile" ? [entity.id] : [])),
  );
  const wanted = new Set(
    restoring.flatMap((entity) =>
      (entity.entityType === "track" || entity.entityType === "image") &&
      !restoringIds.has(entity.sourceFileId) &&
      !isLive(lib, "sourceFile", entity.sourceFileId)
        ? [entity.sourceFileId]
        : [],
    ),
  );
  const found: Pick<TrashSnapshot, "entities" | "sourceFileTags"> = {
    entities: [],
    sourceFileTags: [],
  };
  if (wanted.size === 0) {
    return found;
  }
  for (const other of lib.sql.exec<{ snapshot: string }>(
    "SELECT snapshot FROM trash WHERE trash_id <> ? AND purge_at > ?",
    trashId,
    Date.now(),
  )) {
    const snapshot = JSON.parse(other.snapshot) as TrashSnapshot;
    for (const entity of snapshot.entities) {
      if (entity.entityType === "sourceFile" && wanted.delete(entity.id)) {
        found.entities.push(entity);
        found.sourceFileTags.push(
          ...snapshot.sourceFileTags.filter(({ sourceFileId }) => sourceFileId === entity.id),
        );
      }
    }
  }
  return found;
}

/** The deletions in the trash that hold any of `keys`. */
function trashHolding(lib: LibraryDurableObject, keys: ReadonlySet<string>, except: string) {
  const holding: string[] = [];
  for (const row of lib.sql.exec<{ trash_id: string; snapshot: string }>(
    "SELECT trash_id, snapshot FROM trash WHERE trash_id <> ? AND purge_at > ?",
    except,
    Date.now(),
  )) {
    const snapshot = JSON.parse(row.snapshot) as TrashSnapshot;
    if (snapshot.entities.some(({ entityType, id }) => keys.has(key(entityType, id)))) {
      holding.push(row.trash_id);
    }
  }
  return holding;
}

/**
 * Puts back what a deletion in the trash removed, as synced changes, and takes it out of the
 * trash. What it belonged to must still be there: a track needs its album, so an album deleted
 * after it is restored first. Tags and playlist entries whose tag or track is gone stay out, and
 * an image whose role another image took since comes back without it.
 */
export function restoreTrash(
  lib: LibraryDurableObject,
  trashId: string,
): LibraryResult<{
  revision: number;
  restored: number;
}> {
  const row = [
    ...lib.sql.exec<{ snapshot: string }>(
      "SELECT snapshot FROM trash WHERE trash_id = ? AND purge_at > ?",
      trashId,
      Date.now(),
    ),
  ][0];
  if (!row) {
    return fail(404, "Trash entry not found");
  }
  const snapshot = JSON.parse(row.snapshot) as TrashSnapshot;
  const restoring = snapshot.entities.filter(({ entityType, id }) => !isLive(lib, entityType, id));
  // An original that tracks of several deletions shared went with the last of them; it comes back
  // with any of them. Its other deletion keeps it in the bucket until then.
  const sharedOriginals = sharedSourceFiles(lib, restoring, trashId);
  restoring.push(...sharedOriginals.entities);
  snapshot.sourceFileTags.push(...sharedOriginals.sourceFileTags);
  const restoringKeys = new Set(restoring.map(({ entityType, id }) => key(entityType, id)));
  const present = (entityType: string, entityId: string) =>
    restoringKeys.has(key(entityType, entityId)) || isLive(lib, entityType, entityId);
  const missing = new Set(
    restoring.flatMap((entity) =>
      requiredEntities(entity).flatMap(({ entityType, entityId }) =>
        present(entityType, entityId) ? [] : [key(entityType, entityId)],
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

  let revision = currentRevision(lib);
  const occurredAt = new Date().toISOString();
  const put = (entity: Entity) => {
    revision += 1;
    const value = EntitySchema.parse({
      ...entity,
      revision,
      updatedAt: occurredAt,
    });
    persistEntity(lib, value, revision, Date.now());
    lib.sql.exec(
      `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
       VALUES (?, ?, NULL, ?, ?)`,
      revision,
      crypto.randomUUID(),
      JSON.stringify({
        type: "put",
        entityType: value.entityType,
        entityId: value.id,
        value,
      }),
      occurredAt,
    );
  };
  const liveRoleTaken = (owner: { type: string; id: string }, role: string) =>
    [
      ...lib.sql.exec(
        `SELECT 1 AS present FROM images AS image
           JOIN entities AS entity ON entity.entity_type = 'image'
            AND entity.entity_id = image.image_id AND entity.deleted = 0
          WHERE image.owner_type = ? AND image.owner_id = ? AND image.role = ?`,
        owner.type,
        owner.id,
        role,
      ),
    ].length > 0;

  lib.ctx.storage.transactionSync(() => {
    for (const entity of restoring.toSorted(
      (left, right) => RESTORE_ORDER[left.entityType] - RESTORE_ORDER[right.entityType],
    )) {
      if (entity.entityType === "track" || entity.entityType === "album") {
        put({ ...entity, tagIds: entity.tagIds.filter((tagId) => present("tag", tagId)) });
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
        tagged.get(key(entityType, entityId)) ?? entitiesByKeys(lib, [{ entityType, entityId }])[0];
      if (
        (target?.entityType !== "album" && target?.entityType !== "track") ||
        !isLive(lib, "tag", tagId) ||
        target.tagIds.includes(tagId)
      ) {
        continue;
      }
      tagged.set(key(entityType, entityId), {
        ...target,
        tagIds: [...target.tagIds, tagId],
      });
    }
    tagged.forEach(put);

    for (const rule of snapshot.rules) {
      lib.sql.exec(
        `INSERT OR IGNORE INTO profile_visibility_rules(
           profile_id, subject_type, subject_id, effect, updated_at)
         SELECT profile_id, ?, ?, ?, ? FROM profiles WHERE profile_id = ?`,
        rule.subjectType,
        rule.subjectId,
        rule.effect,
        Date.now(),
        rule.profileId,
      );
    }
    for (const { sourceFileId, tags } of snapshot.sourceFileTags) {
      lib.sql.exec(
        "INSERT OR REPLACE INTO source_file_tags(source_file_id, tags) VALUES (?, ?)",
        sourceFileId,
        tags,
      );
    }
    lib.sql.exec("DELETE FROM trash_objects WHERE trash_id = ?", trashId);
    lib.sql.exec("DELETE FROM trash WHERE trash_id = ?", trashId);
    setLibraryRevision(lib, revision, Date.now());
  });
  return ok({
    revision,
    restored: restoring.length,
  });
}

/**
 * The originals a deletion in the trash still holds, laid out as an archive: the files that were
 * uploaded, not the pictures taken out of them nor the converted copies. It lets what cannot be
 * restored, such as a track whose album was purged, still be rescued. `missing` names the files
 * whose CRC-32 was never recorded.
 */
export function trashOriginals(
  lib: LibraryDurableObject,
  trashId: string,
): LibraryResult<ArchivePlan> {
  const row = [
    ...lib.sql.exec<{ name: string; kind: string; snapshot: string }>(
      "SELECT name, kind, snapshot FROM trash WHERE trash_id = ? AND purge_at > ?",
      trashId,
      Date.now(),
    ),
  ][0];
  if (!row) {
    return fail(404, "Trash entry not found");
  }
  const held = new Set(
    [
      ...lib.sql.exec<{ object_key: string }>(
        "SELECT object_key FROM trash_objects WHERE trash_id = ?",
        trashId,
      ),
    ].map(({ object_key }) => object_key),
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
    const blob = [
      ...lib.sql.exec<{ byte_size: number; crc32: number | null }>(
        "SELECT byte_size, crc32 FROM media_blobs WHERE object_key = ?",
        entity.objectKey,
      ),
    ][0];
    const crc32 = entity.crc32 ?? blob?.crc32 ?? null;
    if (!blob || crc32 === null) {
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
      size: blob.byte_size,
      crc32,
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
