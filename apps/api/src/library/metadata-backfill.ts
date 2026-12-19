import {
  CURRENT_AUDIO_ANALYSIS_ALGORITHM,
  FrameCueRangeSchema,
  TransformCommandSchema,
  type FrameCueRange,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { sendTransforms } from "../jobs/queue-send.ts";
import { uuidV7 } from "../utils.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import type { CompletedArtifact } from "./ingest.ts";
import { createJob } from "./jobs.ts";
import { bumpLibraryRevision } from "./store.ts";
import type { EntityRow } from "./types.ts";

/** Inspect items queued by one repair; a later repair queues the rest. */
const BACKFILLS_PER_REPAIR = 500;
/** An inspect item nothing has started for this long may have lost its queue message. */
const STALLED_AFTER_MS = 60 * 60 * 1000;

export type OutdatedMetadataItem =
  | {
      kind: "image";
      imageId: string;
      userId: string;
      name: string;
      sourceFileId: string;
      objectKey: string;
      queued: boolean;
    }
  | {
      kind: "audio";
      userId: string;
      name: string;
      sourceFileId: string;
      objectKey: string;
      tracks: { trackId: string; cueRange: FrameCueRange | null }[];
      queued: boolean;
    };

/**
 * Finds live images missing their spatial placeholder or source technical info, and live audio
 * source files whose tracks are missing source technical info or current-algorithm audio analysis.
 */
export function outdatedMetadata(
  lib: LibraryDurableObject,
  excludeImageIds: ReadonlySet<string> = new Set(),
): OutdatedMetadataItem[] {
  const items: OutdatedMetadataItem[] = [];

  // 1. Live images missing `placeholder` or `sourceFile.image` whose original is still stored.
  const imageRows = lib.sql.exec<{
    image_id: string;
    user_id: string;
    name: string;
    source_file_id: string;
    object_key: string;
    queued: number;
  }>(
    `SELECT image.image_id, source.user_id, image.name,
            image.source_file_id, source.blob_object_key AS object_key,
            EXISTS (
              SELECT 1 FROM job_commands AS command
                JOIN job_items AS item ON item.item_id = command.item_id
               WHERE item.status IN ('pending', 'running')
                 AND json_extract(command.command, '$.inspectPlan.kind') = 'image'
                 AND json_extract(command.command, '$.inspectPlan.imageId') = image.image_id
            ) AS queued
       FROM images AS image
       JOIN entities AS entity
         ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
        AND entity.deleted = 0
       JOIN source_files AS source ON source.source_file_id = image.source_file_id
       JOIN entities AS source_entity
         ON source_entity.entity_type = 'sourceFile'
        AND source_entity.entity_id = source.source_file_id
        AND source_entity.deleted = 0
      WHERE source.blob_object_key IS NOT NULL
        AND (image.placeholder IS NULL OR json_extract(source.media_info_json, '$.image') IS NULL)
      ORDER BY image.image_id`,
  );
  for (const row of imageRows) {
    if (excludeImageIds.has(row.image_id)) {
      continue;
    }
    items.push({
      kind: "image",
      imageId: row.image_id,
      userId: row.user_id,
      name: row.name,
      sourceFileId: row.source_file_id,
      objectKey: row.object_key,
      queued: row.queued === 1,
    });
  }

  // 2. Live audio source files with tracks missing `sourceFile.audio` or current audio analysis.
  const audioRows = lib.sql.exec<{
    source_file_id: string;
    user_id: string;
    filename: string;
    object_key: string;
    source_has_audio_info: number;
    track_id: string;
    cue_range_json: string | null;
    algorithm: string | null;
    queued: number;
  }>(
    `SELECT source.source_file_id, source.user_id, source.filename,
            source.blob_object_key AS object_key,
            (json_extract(source.media_info_json, '$.audio') IS NOT NULL) AS source_has_audio_info,
            track.entity_id AS track_id,
            json_extract(track.payload, '$.cueRange') AS cue_range_json,
            analysis.algorithm AS algorithm,
            EXISTS (
              SELECT 1 FROM job_commands AS command
                JOIN job_items AS item ON item.item_id = command.item_id
               WHERE item.status IN ('pending', 'running')
                 AND json_extract(command.command, '$.inspectPlan.kind') = 'audio'
                 AND json_extract(command.command, '$.sourceFileId') = source.source_file_id
            ) AS queued
       FROM entities AS track
       JOIN source_files AS source
         ON source.source_file_id = json_extract(track.payload, '$.sourceFileId')
       JOIN entities AS source_entity
         ON source_entity.entity_type = 'sourceFile'
        AND source_entity.entity_id = source.source_file_id
        AND source_entity.deleted = 0
       LEFT JOIN track_analysis AS analysis
         ON analysis.track_id = track.entity_id
      WHERE track.entity_type = 'track' AND track.deleted = 0
        AND source.blob_object_key IS NOT NULL
      ORDER BY source.source_file_id, track.entity_id`,
  );

  const bySource = new Map<
    string,
    {
      userId: string;
      name: string;
      objectKey: string;
      needsBackfill: boolean;
      queued: boolean;
      tracks: {
        trackId: string;
        cueRange: FrameCueRange | null;
      }[];
    }
  >();
  for (const row of audioRows) {
    let entry = bySource.get(row.source_file_id);
    if (!entry) {
      entry = {
        userId: row.user_id,
        name: row.filename,
        objectKey: row.object_key,
        needsBackfill: row.source_has_audio_info === 0,
        queued: row.queued === 1,
        tracks: [],
      };
      bySource.set(row.source_file_id, entry);
    }
    if (row.algorithm !== CURRENT_AUDIO_ANALYSIS_ALGORITHM) {
      entry.needsBackfill = true;
    }
    const parsedCueRange = row.cue_range_json
      ? FrameCueRangeSchema.parse(JSON.parse(row.cue_range_json))
      : null;
    entry.tracks.push({
      trackId: row.track_id,
      cueRange: parsedCueRange,
    });
  }
  for (const [sourceFileId, entry] of bySource) {
    if (!entry.needsBackfill || entry.tracks.length === 0) {
      continue;
    }
    items.push({
      kind: "audio",
      userId: entry.userId,
      name: entry.name,
      sourceFileId,
      objectKey: entry.objectKey,
      tracks: entry.tracks,
      queued: entry.queued,
    });
  }

  return items;
}

async function resendStalledBackfills(lib: LibraryDurableObject): Promise<number> {
  const commands = [
    ...lib.sql.exec<{ command: string }>(
      `SELECT command.command
         FROM job_commands AS command
         JOIN job_items AS item ON item.item_id = command.item_id
        WHERE item.status = 'pending' AND item.updated_at < ?
          AND json_extract(command.command, '$.inspectPlan') IS NOT NULL
        ORDER BY command.item_id LIMIT ?`,
      Date.now() - STALLED_AFTER_MS,
      BACKFILLS_PER_REPAIR,
    ),
  ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command)));
  await sendTransforms(lib.env, commands);
  return commands.length;
}

/**
 * Queues inspect-only backfill jobs for sources missing placeholders, source technical info, or
 * current-algorithm audio analysis. When `executor` is `"local"`, the job is not sent to the cloud
 * queue and its `jobId` is returned for the CLI to execute via `/api/local-transforms`.
 */
export async function queueMetadataBackfills(
  lib: LibraryDurableObject,
  targets: readonly OutdatedMetadataItem[],
  executor: "cloud" | "local" = "cloud",
): Promise<{
  count: number;
  jobId: string | null;
}> {
  const waiting = targets.filter(({ queued }) => !queued).slice(0, BACKFILLS_PER_REPAIR);
  const resent = executor === "cloud" ? await resendStalledBackfills(lib) : 0;
  if (waiting.length === 0) {
    return {
      count: resent,
      jobId: null,
    };
  }
  const jobId = uuidV7();
  const now = new Date().toISOString();
  const items: unknown[] = [];
  const commands: TransformCommand[] = [];
  for (const target of waiting) {
    const itemId = uuidV7();
    const inspectPlan =
      target.kind === "image"
        ? { kind: "image" as const, imageId: target.imageId }
        : { kind: "audio" as const, tracks: target.tracks };
    commands.push(
      TransformCommandSchema.parse({
        schemaVersion: 1,
        idempotencyKey: `metadata-backfill:${target.userId}:${target.sourceFileId}:${jobId}`,
        userId: target.userId,
        jobId,
        itemId,
        sourceFileId: target.sourceFileId,
        sourceObjectKey: target.objectKey,
        executor,
        artifacts: [],
        inspectPlan,
      }),
    );
    items.push({
      id: itemId,
      jobId,
      sourceFileId: target.sourceFileId,
      filename: target.name,
      status: "pending",
      attempt: 0,
      artifactIds: [],
      error: null,
      revision: 0,
      updatedAt: now,
    });
  }
  const created = createJob(lib, {
    job: {
      id: jobId,
      userId: waiting[0]!.userId,
      kind: "repair",
      status: "queued",
      itemIds: items.map((item) => (item as { id: string }).id),
      requestedAt: now,
      startedAt: null,
      finishedAt: null,
      revision: 0,
      updatedAt: now,
    },
    items,
    artifacts: [],
    commands,
    idempotencyKey: `metadata-backfill:${jobId}`,
  });
  if (!created.ok) {
    throw new Error(`Metadata backfill job was not created: ${created.message}`);
  }
  if (executor === "cloud") {
    await sendTransforms(lib.env, commands);
  }
  return {
    count: resent + waiting.length,
    jobId,
  };
}

/** Applies the result of an inspect-only backfill item without touching media variants. */
export function applyInspectResult(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artifacts: readonly CompletedArtifact[],
  source: TransformResult["source"] | undefined,
  now: string,
): void {
  const plan = command.inspectPlan;
  if (!plan) {
    return;
  }

  const updates: unknown[] = [];

  // Update the sourceFile entity with technical info if newly measured.
  const sourceRow = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities WHERE entity_type = 'sourceFile' AND entity_id = ? AND deleted = 0`,
      command.sourceFileId,
    ),
  ][0];
  const sourceFile = sourceRow ? projectEntity(lib, sourceRow) : null;
  if (sourceFile?.entityType === "sourceFile") {
    if (plan.kind === "image" && source?.image && !sourceFile.image) {
      updates.push({ ...sourceFile, image: source.image, updatedAt: now });
    } else if (plan.kind === "audio" && source?.audio && !sourceFile.audio) {
      updates.push({ ...sourceFile, audio: source.audio, updatedAt: now });
    }
  }

  if (plan.kind === "image") {
    const result = artifacts.find(
      (artifact) => artifact.outcome === "ready" && artifact.artifactId === plan.imageId,
    );
    const imageRow = [
      ...lib.sql.exec<EntityRow>(
        `SELECT entity_type, entity_id, payload, revision, updated_at
           FROM entities WHERE entity_type = 'image' AND entity_id = ? AND deleted = 0`,
        plan.imageId,
      ),
    ][0];
    const image = imageRow ? projectEntity(lib, imageRow) : null;
    if (image?.entityType === "image" && result) {
      updates.push({
        ...image,
        width: source?.image?.width ?? result.width ?? image.width,
        height: source?.image?.height ?? result.height ?? image.height,
        ...(result.placeholder ? { placeholder: result.placeholder } : {}),
        updatedAt: now,
      });
    }
  }

  if (updates.length > 0) {
    materializeEntities(lib, command, updates, now);
  }

  if (plan.kind === "audio") {
    const byTrack = new Map(
      artifacts
        .filter((artifact) => artifact.outcome === "ready" && artifact.analysis !== undefined)
        .map((artifact) => [artifact.artifactId, artifact.analysis!]),
    );
    const toStore = plan.tracks.flatMap(({ trackId }) => {
      const analysis = byTrack.get(trackId);
      return analysis ? [{ trackId, analysis }] : [];
    });
    if (toStore.length > 0) {
      if (updates.length === 0) {
        bumpLibraryRevision(lib);
      }
      for (const { trackId, analysis } of toStore) {
        storeTrackAnalysis(lib, trackId, analysis);
      }
    }
  }
}
