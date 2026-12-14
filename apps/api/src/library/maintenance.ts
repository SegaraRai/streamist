import { EntitySchema, type Entity, type PlannedEntityWrite } from "@streamist/core";

import { encodeBackupRow } from "../ops/backups.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { activeEntities, deleteStoredEntity, persistEntity } from "./entities.ts";
import { reconcileIngestIntegrity } from "./ingest.ts";
import { currentRevision } from "./store.ts";

export async function backup(lib: LibraryDurableObject): Promise<Response> {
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
  const tables = schema
    .filter((entry) => entry.type === "table")
    .map((table) => ({
      name: table.name,
      sql: table.sql,
      rows: [
        ...lib.sql.exec<{ [key: string]: SqlStorageValue }>(
          `SELECT * FROM "${table.name.replaceAll('"', '""')}"`,
        ),
      ].map(encodeBackupRow),
    }));
  return Response.json({
    ok: true,
    data: {
      kind: "streamist.library-backup",
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      revision: currentRevision(lib),
      pitrBookmark: await lib.ctx.storage.getCurrentBookmark(),
      schema,
      tables,
    },
  });
}

export function usage(lib: LibraryDurableObject): Response {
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
  const sourceBytes =
    [
      ...lib.sql.exec<{ bytes: number }>(
        `SELECT COALESCE(SUM(blob.byte_size), 0) AS bytes
           FROM media_blobs AS blob
          WHERE EXISTS (
            SELECT 1
              FROM source_files AS source
              JOIN entities AS entity
                ON entity.entity_type = 'sourceFile'
               AND entity.entity_id = source.source_file_id
             WHERE source.blob_object_key = blob.object_key AND entity.deleted = 0
          )`,
      ),
    ][0]?.bytes ?? 0;
  const variantBytes =
    [
      ...lib.sql.exec<{ bytes: number }>(
        `SELECT COALESCE(SUM(blob.byte_size), 0) AS bytes
           FROM media_blobs AS blob
          WHERE EXISTS (
            SELECT 1
              FROM audio_variants AS variant
              JOIN entities AS entity ON entity.entity_type = 'audioVariant'
                AND entity.entity_id = variant.variant_id
             WHERE variant.blob_object_key = blob.object_key AND entity.deleted = 0
          ) OR EXISTS (
            SELECT 1
              FROM image_variants AS variant
              JOIN entities AS entity ON entity.entity_type = 'imageVariant'
                AND entity.entity_id = variant.variant_id
             WHERE variant.blob_object_key = blob.object_key AND entity.deleted = 0
          )`,
      ),
    ][0]?.bytes ?? 0;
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
  return Response.json({
    ok: true,
    data: {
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
    },
  });
}

export async function repair(lib: LibraryDurableObject, apply: boolean): Promise<Response> {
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
      lib.sql.exec(
        "UPDATE library_state SET revision = ?, updated_at = ? WHERE singleton = 1",
        revision,
        Date.now(),
      );
    });
    if (deletions.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
      wakeDeletionConsumer(lib);
    }
  }
  const integrity = await reconcileIngestIntegrity(lib, apply, entities);
  return Response.json({
    ok: true,
    data: {
      revision: currentRevision(lib),
      danglingPlaylistEntries,
      danglingImageOwners,
      danglingTrackAlbumIds,
      danglingTrackArtistIds,
      orphanVariants,
      applied: apply,
      eventIds,
      ...integrity,
    },
  });
}
