import { EntitySchema, type Entity } from "@streamist/core/library";
import { RepairReportSchema, RepairStatusSchema } from "@streamist/core/maintenance";
import type { PlannedEntityWrite } from "@streamist/core/management";

import { longUnusedArtistIds } from "./artist-cleanup.ts";
import { missingAttachments } from "./attachments.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { libraryEntity } from "./entities.ts";
import { entityWriter } from "./entity-writes.ts";
import { outdatedImages, queueImageRefreshes } from "./image-refresh.ts";
import { reconcileIngestIntegrity } from "./ingest.ts";
import { outdatedMetadata, queueMetadataBackfills } from "./metadata-backfill.ts";
import countDanglingTracks from "./queries/maintenance/count-dangling-tracks.sql";
import countJobsByStatus from "./queries/maintenance/count-jobs-by-status.sql";
import countLiveEntitiesByType from "./queries/maintenance/count-live-entities-by-type.sql";
import countPendingDeletions from "./queries/maintenance/count-pending-deletions.sql";
import getActiveRepairJob from "./queries/maintenance/get-active-repair-job.sql";
import getDeletionOutboxSummary from "./queries/maintenance/get-deletion-outbox-summary.sql";
import getLastRepair from "./queries/maintenance/get-last-repair.sql";
import getRecordCounts from "./queries/maintenance/get-record-counts.sql";
import listDanglingPlaylists from "./queries/maintenance/list-dangling-playlists.sql";
import listLocalRepairJobs from "./queries/maintenance/list-local-repair-jobs.sql";
import listOrphanVariants from "./queries/maintenance/list-orphan-variants.sql";
import listOwnerlessImages from "./queries/maintenance/list-ownerless-images.sql";
import setLastRepair from "./queries/maintenance/set-last-repair.sql";
import sumLiveSourceBytes from "./queries/maintenance/sum-live-source-bytes.sql";
import sumLiveVariantBytes from "./queries/maintenance/sum-live-variant-bytes.sql";
import { ok } from "./result.ts";
import { entityExists } from "./snapshot.ts";
import { currentRevision } from "./store.ts";
import { trashUsage } from "./trash.ts";

export function usage(lib: LibraryDurableObject) {
  const entityCounts: Record<string, number> = {};
  for (const row of countLiveEntitiesByType.runSync(lib.sql)) {
    entityCounts[row.entity_type] = row.count;
  }
  // Count each R2 blob once regardless of how many files reference it. The inner queries collect
  // referenced blobs in a single pass instead of scanning per blob.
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
  // Queries find what is wrong; only entities to repair are loaded, as all would not fit in memory.
  const repairedEntities: Entity[] = [];
  const deletions: PlannedEntityWrite[] = [];
  const now = new Date();

  const playlists = listDanglingPlaylists.runSync(lib.sql);
  const ownerlessImages = listOwnerlessImages.runSync(lib.sql);
  const danglingTracks = countDanglingTracks.runSync(lib.sql);
  const orphanVariants = listOrphanVariants.runSync(lib.sql);
  const unattachedFiles = missingAttachments(lib, userId, now.toISOString()).map((value) =>
    EntitySchema.parse(value),
  );
  const unusedArtists = longUnusedArtistIds(lib);
  if (apply) {
    for (const { id } of playlists) {
      const playlist = libraryEntity(lib, "playlist", id)!;
      repairedEntities.push(
        EntitySchema.parse({
          ...playlist,
          entityType: "playlist",
          entries: playlist.entries.filter(({ trackId }) => entityExists(lib, "track", trackId)),
        }),
      );
    }
    repairedEntities.push(...unattachedFiles);
    const remove = (entityType: "image" | "artist") => (entityId: string) => ({
      type: "delete" as const,
      entityType,
      entityId,
      objectKey: null,
    });
    deletions.push(
      ...ownerlessImages.map(({ id }) => id).map(remove("image")),
      ...orphanVariants.map(({ id, entity_type, object_key }) => ({
        type: "delete" as const,
        entityType: entity_type,
        entityId: id,
        objectKey: object_key,
      })),
      ...unusedArtists.map(remove("artist")),
    );
  }
  const writes: PlannedEntityWrite[] = [
    ...repairedEntities.map((entity): PlannedEntityWrite => ({
      type: "put",
      entity,
    })),
    ...deletions,
  ];
  const eventIds: string[] = [];
  if (apply && writes.length > 0) {
    lib.ctx.storage.transactionSync(() => {
      const writer = entityWriter(lib);
      for (const write of writes) {
        eventIds.push(writer.write(write, "orphan_variant"));
      }
      writer.finish();
    });
    if (deletions.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
      wakeDeletionConsumer(lib);
    }
  }
  const integrity = await reconcileIngestIntegrity(lib, apply, userId);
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
    ? await queueMetadataBackfills(lib, outdatedMeta.items, executor)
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
    danglingPlaylistEntries: playlists.reduce((sum, { entries }) => sum + entries, 0),
    danglingImageOwners: ownerlessImages.length,
    danglingTrackAlbumIds: danglingTracks.without_album,
    danglingTrackArtistIds: danglingTracks.without_artist,
    orphanVariants: orphanVariants.length,
    unattachedFiles: unattachedFiles.length,
    unusedArtists: unusedArtists.length,
    applied: apply,
    eventIds,
    ...integrity,
    outdatedImages: outdated.length,
    queuedImageRefreshes: imageRefresh.count,
    outdatedMetadata: outdatedMeta.count,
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
