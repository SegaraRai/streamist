import { EntitySchema, entityKey, type Entity } from "@streamist/core/library";
import { RepairReportSchema, RepairStatusSchema } from "@streamist/core/maintenance";
import type { PlannedEntityWrite } from "@streamist/core/management";

import { encodeBackupRow } from "../ops/backups.ts";
import { GzipText } from "../ops/gzip-text.ts";
import { longUnusedArtistIds } from "./artist-cleanup.ts";
import { missingAttachments } from "./attachments.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { activeEntities, deleteStoredEntity, persistEntity } from "./entities.ts";
import { outdatedImages, queueImageRefreshes } from "./image-refresh.ts";
import { reconcileIngestIntegrity } from "./ingest.ts";
import { outdatedMetadata, queueMetadataBackfills } from "./metadata-backfill.ts";
import countJobsByStatus from "./queries/maintenance/count-jobs-by-status.sql";
import countLiveEntitiesByType from "./queries/maintenance/count-live-entities-by-type.sql";
import countPendingDeletions from "./queries/maintenance/count-pending-deletions.sql";
import deleteOrderedRelationGroupsForOwner from "./queries/maintenance/delete-ordered-relation-groups-for-owner.sql";
import deleteOrderedRelationsForOwner from "./queries/maintenance/delete-ordered-relations-for-owner.sql";
import enqueueOrphanVariantDeletion from "./queries/maintenance/enqueue-orphan-variant-deletion.sql";
import getActiveRepairJob from "./queries/maintenance/get-active-repair-job.sql";
import getDeletionOutboxSummary from "./queries/maintenance/get-deletion-outbox-summary.sql";
import getLastRepair from "./queries/maintenance/get-last-repair.sql";
import getRecordCounts from "./queries/maintenance/get-record-counts.sql";
import insertSyncEvent from "./queries/maintenance/insert-sync-event.sql";
import listBackupSchema from "./queries/maintenance/list-backup-schema.sql";
import listLocalRepairJobs from "./queries/maintenance/list-local-repair-jobs.sql";
import markEntityDeleted from "./queries/maintenance/mark-entity-deleted.sql";
import setLastRepair from "./queries/maintenance/set-last-repair.sql";
import sumLiveSourceBytes from "./queries/maintenance/sum-live-source-bytes.sql";
import sumLiveVariantBytes from "./queries/maintenance/sum-live-variant-bytes.sql";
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
  const schema = listBackupSchema.runSync(lib.sql);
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
  for (const row of countLiveEntitiesByType.runSync(lib.sql)) {
    entityCounts[row.entity_type] = row.count;
  }
  // A blob counts once, however many files share it. The inner queries list the blobs in use in one
  // pass: asking for each blob whether something uses it would take SQLite a scan of the library
  // per blob.
  const sourceBytes = sumLiveSourceBytes.runSync(lib.sql)?.bytes ?? 0;
  const variantBytes = sumLiveVariantBytes.runSync(lib.sql)?.bytes ?? 0;
  const jobs = Object.fromEntries(
    countJobsByStatus.runSync(lib.sql).map(({ status, count }) => [status, count]),
  );
  const pendingDeletionObjects = countPendingDeletions.runSync(lib.sql)?.count ?? 0;
  const deletionRows = getDeletionOutboxSummary.runSync(lib.sql, {
    now: Date.now(),
  });
  const records = getRecordCounts.runSync(lib.sql);
  const lastRepairRow = getLastRepair.runSync(lib.sql);
  let lastRepair = null;
  if (lastRepairRow?.last_repair_json) {
    try {
      const parsed = RepairStatusSchema.safeParse(JSON.parse(lastRepairRow.last_repair_json));
      if (parsed.success) {
        lastRepair = parsed.data;
      }
    } catch {
      // Ignore corrupt stored summary; the next check overwrites it.
    }
  }
  const activeRepairRow = getActiveRepairJob.runSync(lib.sql);
  const activeRepairJob =
    activeRepairRow?.jobId && activeRepairRow.totalItems > 0
      ? {
          jobId: activeRepairRow.jobId,
          totalItems: activeRepairRow.totalItems,
          completedItems: activeRepairRow.completedItems ?? 0,
          failedItems: activeRepairRow.failedItems ?? 0,
          runningItems: activeRepairRow.runningItems ?? 0,
          pendingItems: activeRepairRow.pendingItems ?? 0,
        }
      : null;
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
    records: {
      jobItems: records.jobItems ?? 0,
      artifacts: records.artifacts ?? 0,
      commandBytes: records.commandBytes ?? 0,
      syncEvents: records.syncEvents ?? 0,
      plays: records.plays ?? 0,
    },
    lastRepair,
    activeRepairJob,
  });
}

/** Checks the library, and with `apply` repairs it; `userId` owns the library's objects. */
export async function repair(
  lib: LibraryDurableObject,
  apply: boolean,
  userId: string,
  executor: "cloud" | "local" = "cloud",
  trigger: "manual" | "scheduled" = "manual",
) {
  const entities = activeEntities(lib);
  const ids = new Set(entities.map((entity) => entityKey(entity.entityType, entity.id)));
  const repairedEntities = new Map<string, Entity>();
  const deletions: PlannedEntityWrite[] = [];
  const repairEntity = (entity: Entity, patch: object): void => {
    const key = entityKey(entity.entityType, entity.id);
    const current = repairedEntities.get(key) ?? entity;
    repairedEntities.set(key, EntitySchema.parse({ ...current, ...patch }));
  };
  let danglingPlaylistEntries = 0;
  let danglingImageOwners = 0;
  let danglingTrackAlbumIds = 0;
  let danglingTrackArtistIds = 0;
  let orphanVariants = 0;
  for (const entity of entities) {
    if (entity.entityType === "playlist") {
      const entries = entity.entries.filter(({ trackId }) => ids.has(entityKey("track", trackId)));
      danglingPlaylistEntries += entity.entries.length - entries.length;
      if (apply && entries.length !== entity.entries.length) {
        repairEntity(entity, { entries });
      }
    }
    if (entity.entityType === "image" && !ids.has(entityKey(entity.owner.type, entity.owner.id))) {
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
      if (!ids.has(entityKey("album", entity.albumId))) {
        danglingTrackAlbumIds += 1;
      }
      if (entity.credits.some((credit) => !ids.has(entityKey("artist", credit.artistId)))) {
        danglingTrackArtistIds += 1;
      }
    }
    if (
      (entity.entityType === "audioVariant" && !ids.has(entityKey("track", entity.trackId))) ||
      (entity.entityType === "imageVariant" && !ids.has(entityKey("image", entity.imageId)))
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
  const unattachedFiles = missingAttachments(entities, new Date().toISOString()).map((value) =>
    EntitySchema.parse(value),
  );
  if (apply) {
    for (const attachment of unattachedFiles) {
      repairedEntities.set(entityKey(attachment.entityType, attachment.id), attachment);
    }
  }
  const unusedArtists = longUnusedArtistIds(lib, entities);
  if (apply) {
    deletions.push(
      ...unusedArtists.map((entityId) => ({
        type: "delete" as const,
        entityType: "artist" as const,
        entityId,
        objectKey: null,
      })),
    );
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
          insertSyncEvent.runSync(lib.sql, {
            revision,
            eventId,
            operation: JSON.stringify({
              type: "put",
              entityType: entity.entityType,
              entityId: entity.id,
              value: entity,
            }),
            occurredAt,
          });
        } else if (write.type === "delete") {
          deleteStoredEntity(lib, write.entityType, write.entityId);
          markEntityDeleted.runSync(lib.sql, {
            revision,
            updatedAt: Date.now(),
            entityType: write.entityType,
            entityId: write.entityId,
          });
          deleteOrderedRelationsForOwner.runSync(lib.sql, {
            ownerType: write.entityType,
            ownerId: write.entityId,
          });
          deleteOrderedRelationGroupsForOwner.runSync(lib.sql, {
            ownerType: write.entityType,
            ownerId: write.entityId,
          });
          if (write.objectKey) {
            enqueueOrphanVariantDeletion.runSync(lib.sql, {
              objectKey: write.objectKey,
              nextAttemptAt: Date.now(),
            });
          }
          insertSyncEvent.runSync(lib.sql, {
            revision,
            eventId,
            operation: JSON.stringify({
              type: "delete",
              entityType: write.entityType,
              entityId: write.entityId,
            }),
            occurredAt,
          });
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
  const imageRefresh = apply
    ? await queueImageRefreshes(lib, outdated, executor)
    : {
        count: 0,
        jobId: null,
      };
  // Sources missing placeholders, source technical info, or current audio analysis are inspected
  // without re-encoding their media variants.
  const outdatedImageIds = new Set(outdated.map(({ imageId }) => imageId));
  const outdatedMeta = outdatedMetadata(lib, outdatedImageIds);
  const metadataBackfill = apply
    ? await queueMetadataBackfills(lib, outdatedMeta, executor)
    : {
        count: 0,
        jobId: null,
      };
  const localRepairJobIds =
    apply && executor === "local"
      ? [
          ...new Set([
            ...listLocalRepairJobs.runSync(lib.sql).map((row) => row.job_id),
            ...(imageRefresh.jobId ? [imageRefresh.jobId] : []),
            ...(metadataBackfill.jobId ? [metadataBackfill.jobId] : []),
          ]),
        ]
      : [];
  const report = RepairReportSchema.parse({
    revision: currentRevision(lib),
    danglingPlaylistEntries,
    danglingImageOwners,
    danglingTrackAlbumIds,
    danglingTrackArtistIds,
    orphanVariants,
    unattachedFiles: unattachedFiles.length,
    unusedArtists: unusedArtists.length,
    applied: apply,
    eventIds,
    ...integrity,
    outdatedImages: outdated.length,
    queuedImageRefreshes: imageRefresh.count,
    outdatedMetadata: outdatedMeta.length,
    queuedMetadataBackfills: metadataBackfill.count,
    localRepairJobIds,
  });
  setLastRepair.runSync(lib.sql, {
    lastRepairJson: JSON.stringify(
      RepairStatusSchema.parse({
        checkedAt: new Date().toISOString(),
        applied: apply,
        trigger,
        report,
      }),
    ),
  });
  return ok(report);
}
