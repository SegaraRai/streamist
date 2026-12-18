import { EntitySchema, type Entity, type PlannedEntityWrite } from "@streamist/core";

import { encodeBackupRow } from "../ops/backups.ts";
import { GzipText } from "../ops/gzip-text.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { activeEntities, deleteStoredEntity, persistEntity } from "./entities.ts";
import { outdatedImages, queueImageRefreshes } from "./image-refresh.ts";
import { reconcileIngestIntegrity } from "./ingest.ts";
import { ok } from "./result.ts";
import { currentRevision, setLibraryRevision } from "./store.ts";
import { trashUsage } from "./trash.ts";

/**
 * Everything the library's database holds, as gzipped JSON. A Durable Object has 128 MB, less than
 * a large library takes as JSON, so each row is written out and compressed as it is read. All of
 * it happens in one turn, in which no change can come between two tables.
 */
export async function backup(lib: LibraryDurableObject): Promise<Response> {
  const pitrBookmark = await lib.ctx.storage.getCurrentBookmark();
  const gzip = new GzipText();
  const schema = [
    ...lib.sql.exec<{
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }>(
      `SELECT type, name, tbl_name, sql
         FROM sqlite_schema
        WHERE name NOT LIKE 'sqlite_%' AND name <> '__cf_kv'
        ORDER BY type, name`,
    ),
  ];
  const head = JSON.stringify({
    kind: "streamist.library-backup",
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    revision: currentRevision(lib),
    pitrBookmark,
    schema,
  });
  gzip.write(`${head.slice(0, -1)},"tables":[`);
  for (const [index, table] of schema.filter((entry) => entry.type === "table").entries()) {
    const { name, sql } = table;
    gzip.write(
      `${index > 0 ? "," : ""}{"name":${JSON.stringify(name)},"sql":${JSON.stringify(sql)},"rows":[`,
    );
    let first = true;
    for (const row of lib.sql.exec<{ [key: string]: SqlStorageValue }>(
      `SELECT * FROM "${name.replaceAll('"', '""')}"`,
    )) {
      gzip.write(`${first ? "" : ","}\n${JSON.stringify(encodeBackupRow(row))}`);
      first = false;
    }
    gzip.write("]}");
  }
  gzip.write("]}\n");
  return new Response(gzip.finish());
}

export function usage(lib: LibraryDurableObject) {
  const entityCounts: Record<string, number> = {};
  for (const row of lib.sql.exec<{
    entity_type: string;
    count: number;
  }>(
    `SELECT entity_type, COUNT(*) AS count FROM entities
     WHERE deleted = 0
     GROUP BY entity_type`,
  )) {
    entityCounts[row.entity_type] = row.count;
  }
  // A blob counts once, however many files share it. The inner queries list the blobs in use in one
  // pass: asking for each blob whether something uses it would take SQLite a scan of the library
  // per blob.
  const storedBytes = (inUse: string) =>
    [
      ...lib.sql.exec<{ bytes: number }>(
        `SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM media_blobs WHERE object_key IN (${inUse})`,
      ),
    ][0]?.bytes ?? 0;
  const sourceBytes = storedBytes(
    `SELECT source.blob_object_key
       FROM source_files AS source
       JOIN entities AS entity ON entity.entity_type = 'sourceFile'
         AND entity.entity_id = source.source_file_id
      WHERE entity.deleted = 0`,
  );
  const variantBytes = storedBytes(
    `SELECT variant.blob_object_key
       FROM audio_variants AS variant
       JOIN entities AS entity ON entity.entity_type = 'audioVariant'
         AND entity.entity_id = variant.variant_id
      WHERE entity.deleted = 0
     UNION ALL
     SELECT variant.blob_object_key
       FROM image_variants AS variant
       JOIN entities AS entity ON entity.entity_type = 'imageVariant'
         AND entity.entity_id = variant.variant_id
      WHERE entity.deleted = 0`,
  );
  const jobs = Object.fromEntries(
    [
      ...lib.sql.exec<{ status: string; count: number }>(
        "SELECT status, COUNT(*) AS count FROM jobs GROUP BY status",
      ),
    ].map(({ status, count }) => [status, count]),
  );
  const pendingDeletionObjects =
    [
      ...lib.sql.exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM deletion_outbox WHERE completed_at IS NULL",
      ),
    ][0]?.count ?? 0;
  const deletionRows = [
    ...lib.sql.exec<{
      pending: number;
      leased: number;
      retrying: number;
      completed: number;
      protected: number;
    }>(
      `SELECT
         SUM(CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN completed_at IS NULL AND lease_expires_at > ? THEN 1 ELSE 0 END) AS leased,
         SUM(CASE WHEN completed_at IS NULL AND attempt > 0 THEN 1 ELSE 0 END) AS retrying,
         SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN completed_at IS NOT NULL AND last_error = 'still_referenced'
                  THEN 1 ELSE 0 END) AS protected
       FROM deletion_outbox`,
      Date.now(),
    ),
  ][0];
  return ok({
    revision: currentRevision(lib),
    entities: entityCounts,
    sourceBytes,
    variantBytes,
    pendingDeletionObjects,
    deletionOutbox: {
      pending: deletionRows?.pending ?? 0,
      leased: deletionRows?.leased ?? 0,
      retrying: deletionRows?.retrying ?? 0,
      completed: deletionRows?.completed ?? 0,
      protected: deletionRows?.protected ?? 0,
    },
    jobs,
    trash: trashUsage(lib),
    records: [
      ...lib.sql.exec<{
        jobItems: number;
        artifacts: number;
        commandBytes: number;
        syncEvents: number;
      }>(
        `SELECT (SELECT COUNT(*) FROM job_items) AS jobItems,
                (SELECT COUNT(*) FROM artifacts) AS artifacts,
                (SELECT COALESCE(SUM(length(CAST(command AS BLOB))), 0) FROM job_commands)
                  AS commandBytes,
                (SELECT COUNT(*) FROM sync_events) AS syncEvents`,
      ),
      // Counts answer one row, also of empty tables.
    ][0]!,
  });
}

/** Checks the library, and with `apply` repairs it; `userId` owns the library's objects. */
export async function repair(lib: LibraryDurableObject, apply: boolean, userId: string) {
  const entities = activeEntities(lib);
  const ids = new Set(entities.map((entity) => `${entity.entityType}:${entity.id}`));
  const repairedEntities = new Map<string, Entity>();
  const deletions: PlannedEntityWrite[] = [];
  const repairEntity = (entity: Entity, patch: object): void => {
    const entityKey = `${entity.entityType}:${entity.id}`;
    const current = repairedEntities.get(entityKey) ?? entity;
    repairedEntities.set(entityKey, EntitySchema.parse({ ...current, ...patch }));
  };
  let danglingPlaylistEntries = 0;
  let danglingImageOwners = 0;
  let danglingTrackAlbumIds = 0;
  let danglingTrackArtistIds = 0;
  let orphanVariants = 0;
  for (const entity of entities) {
    if (entity.entityType === "playlist") {
      const entries = entity.entries.filter(({ trackId }) => ids.has(`track:${trackId}`));
      danglingPlaylistEntries += entity.entries.length - entries.length;
      if (apply && entries.length !== entity.entries.length) {
        repairEntity(entity, { entries });
      }
    }
    if (entity.entityType === "image" && !ids.has(`${entity.owner.type}:${entity.owner.id}`)) {
      danglingImageOwners += 1;
      if (apply) {
        deletions.push({
          type: "delete",
          entityType: "image",
          entityId: entity.id,
          objectKey: null,
        });
      }
    }
    if (entity.entityType === "track") {
      if (!ids.has(`album:${entity.albumId}`)) {
        danglingTrackAlbumIds += 1;
      }
      if (entity.credits.some((credit) => !ids.has(`artist:${credit.artistId}`))) {
        danglingTrackArtistIds += 1;
      }
    }
    if (
      (entity.entityType === "audioVariant" && !ids.has(`track:${entity.trackId}`)) ||
      (entity.entityType === "imageVariant" && !ids.has(`image:${entity.imageId}`))
    ) {
      orphanVariants += 1;
      if (apply) {
        deletions.push({
          type: "delete",
          entityType: entity.entityType,
          entityId: entity.id,
          objectKey: entity.objectKey,
        });
      }
    }
  }
  const writes: PlannedEntityWrite[] = [
    ...[...repairedEntities.values()].map((entity): PlannedEntityWrite => ({
      type: "put",
      entity,
    })),
    ...deletions,
  ];
  const eventIds: string[] = [];
  if (apply && writes.length > 0) {
    let revision = currentRevision(lib);
    const occurredAt = new Date().toISOString();
    lib.ctx.storage.transactionSync(() => {
      for (const write of writes) {
        revision += 1;
        const eventId = crypto.randomUUID();
        eventIds.push(eventId);
        if (write.type === "put") {
          const entity = EntitySchema.parse({
            ...write.entity,
            revision,
            updatedAt: occurredAt,
          });
          persistEntity(lib, entity, revision, Date.now());
          lib.sql.exec(
            `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
             VALUES (?, ?, NULL, ?, ?)`,
            revision,
            eventId,
            JSON.stringify({
              type: "put",
              entityType: entity.entityType,
              entityId: entity.id,
              value: entity,
            }),
            occurredAt,
          );
        } else if (write.type === "delete") {
          deleteStoredEntity(lib, write.entityType, write.entityId);
          lib.sql.exec(
            `UPDATE entities SET deleted = 1, revision = ?, updated_at = ?
              WHERE entity_type = ? AND entity_id = ?`,
            revision,
            Date.now(),
            write.entityType,
            write.entityId,
          );
          lib.sql.exec(
            "DELETE FROM ordered_relations WHERE owner_type = ? AND owner_id = ?",
            write.entityType,
            write.entityId,
          );
          lib.sql.exec(
            "DELETE FROM ordered_relation_groups WHERE owner_type = ? AND owner_id = ?",
            write.entityType,
            write.entityId,
          );
          if (write.objectKey) {
            lib.sql.exec(
              `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
               VALUES (?, 'orphan_variant', 0, ?)
               ON CONFLICT(object_key) DO UPDATE SET
                 reason = excluded.reason, attempt = 0,
                 next_attempt_at = excluded.next_attempt_at,
                 lease_owner = NULL, lease_expires_at = NULL,
                 last_error = NULL, completed_at = NULL`,
              write.objectKey,
              Date.now(),
            );
          }
          lib.sql.exec(
            `INSERT INTO sync_events(revision, event_id, mutation_id, operation, occurred_at)
             VALUES (?, ?, NULL, ?, ?)`,
            revision,
            eventId,
            JSON.stringify({
              type: "delete",
              entityType: write.entityType,
              entityId: write.entityId,
            }),
            occurredAt,
          );
        } else {
          throw new Error("Repair plans cannot contain reorder operations");
        }
      }
      setLibraryRevision(lib, revision, Date.now());
    });
    if (deletions.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
      wakeDeletionConsumer(lib);
    }
  }
  const integrity = await reconcileIngestIntegrity(lib, apply, entities, userId);
  // Images rendered before the sizes changed are rendered again from their originals.
  const outdated = outdatedImages(lib);
  const queuedImageRefreshes = apply ? await queueImageRefreshes(lib, outdated) : 0;
  return ok({
    revision: currentRevision(lib),
    danglingPlaylistEntries,
    danglingImageOwners,
    danglingTrackAlbumIds,
    danglingTrackArtistIds,
    orphanVariants,
    applied: apply,
    eventIds,
    ...integrity,
    outdatedImages: outdated.length,
    queuedImageRefreshes,
  });
}
