import {
  TransformCommandSchema,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core/ingest";
import { FrameCueRangeSchema, type FrameCueRange } from "@streamist/core/library";
import { CURRENT_AUDIO_ANALYSIS_ALGORITHM } from "@streamist/core/media";

import { uuidV7 } from "../utils.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import { dispatchCloud } from "./cloud-jobs.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import type { CompletedArtifact } from "./ingest.ts";
import { createJob } from "./jobs.ts";
import getLiveEntity from "./queries/ingest/get-live-entity.sql";
import listAudioBackfills from "./queries/maintenance/list-audio-backfills.sql";
import listImageBackfills from "./queries/maintenance/list-image-backfills.sql";
import { bumpLibraryRevision } from "./store.ts";

/** Inspect items queued by one repair; a later repair queues the rest. */
const BACKFILLS_PER_REPAIR = 500;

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
  const imageRows = listImageBackfills.runSync(lib.sql);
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
      queued: row.queued,
    });
  }

  // 2. Live audio source files with tracks missing `sourceFile.audio` or current audio analysis.
  const audioRows = listAudioBackfills.runSync(lib.sql);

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
        needsBackfill: !row.source_has_audio_info,
        queued: row.queued,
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
  if (waiting.length === 0) {
    return {
      count: 0,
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
    await dispatchCloud(lib);
  }
  return {
    count: waiting.length,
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
  const sourceRow = getLiveEntity.runSync(lib.sql, {
    entityType: "sourceFile",
    entityId: command.sourceFileId,
  });
  const sourceFile = sourceRow ? projectEntity(lib, sourceRow) : null;
  if (sourceFile?.entityType === "sourceFile") {
    if (plan.kind === "image" && source?.image && !sourceFile.image) {
      updates.push({
        ...sourceFile,
        image: source.image,
        updatedAt: now,
      });
    } else if (plan.kind === "audio" && source?.audio && !sourceFile.audio) {
      updates.push({
        ...sourceFile,
        audio: source.audio,
        updatedAt: now,
      });
    }
  }

  if (plan.kind === "image") {
    const result = artifacts.find(
      (artifact) => artifact.outcome === "ready" && artifact.artifactId === plan.imageId,
    );
    const imageRow = getLiveEntity.runSync(lib.sql, {
      entityType: "image",
      entityId: plan.imageId,
    });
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
