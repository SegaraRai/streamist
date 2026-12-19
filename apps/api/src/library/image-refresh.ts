import {
  OfflineMutationEnvelopeSchema,
  TransformCommandSchema,
  imageRenditionWidths,
  mediaTypeForFormat,
  type SourceImageInfo,
  type TransformCommand,
} from "@streamist/core";

import { sendTransforms } from "../jobs/queue-send.ts";
import { planImageVariants } from "../uploads/transform-variants.ts";
import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import { discardObjects, type CompletedArtifact } from "./ingest.ts";
import { createJob } from "./jobs.ts";
import { currentRevision } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";
import type { EntityRow } from "./types.ts";

/** Images queued by one repair; a later repair queues the rest. */
const REFRESHES_PER_REPAIR = 500;
/** A refresh nothing has started for this long may have lost its message. */
const STALLED_AFTER_MS = 60 * 60 * 1000;

interface OutdatedImage {
  imageId: string;
  userId: string;
  name: string;
  sourceFileId: string;
  objectKey: string;
  /** Another refresh of it is waiting or running. */
  queued: boolean;
}

/**
 * That `variant` is not deleted. As a join, SQLite may read every image variant entity for each
 * image instead of the image's own variants.
 */
const LIVE_VARIANT = `EXISTS (
  SELECT 1 FROM entities AS variant_entity
   WHERE variant_entity.entity_type = 'imageVariant'
     AND variant_entity.entity_id = variant.variant_id AND variant_entity.deleted = 0
)`;

/**
 * Images whose variants have other widths than the current preset gives them: they were rendered
 * before the preset changed. An image is as wide as its widest variant, which is no wider than its
 * original, so that width stands in for the original's.
 */
export function outdatedImages(lib: LibraryDurableObject): OutdatedImage[] {
  const rows = lib.sql.exec<{
    image_id: string;
    user_id: string;
    name: string;
    width: number;
    source_file_id: string;
    object_key: string;
    widths: string;
    queued: number;
  }>(
    `SELECT image.image_id, source.user_id, image.name,
            image.width, image.source_file_id, source.blob_object_key AS object_key,
            (SELECT json_group_array(variant.width)
               FROM image_variants AS variant
              WHERE variant.image_id = image.image_id AND ${LIVE_VARIANT}) AS widths,
            EXISTS (
              SELECT 1 FROM job_commands AS command
                JOIN job_items AS item ON item.item_id = command.item_id
               WHERE item.status IN ('pending', 'running')
                 AND json_extract(command.command, '$.imageRefreshPlan.imageId') = image.image_id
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
      ORDER BY image.image_id`,
  );
  const outdated: OutdatedImage[] = [];
  for (const row of rows) {
    const widths = [...new Set(JSON.parse(row.widths) as number[])].toSorted((a, b) => a - b);
    const expected = imageRenditionWidths(row.width);
    if (widths.length === expected.length && widths.every((width, i) => width === expected[i])) {
      continue;
    }
    outdated.push({
      imageId: row.image_id,
      userId: row.user_id,
      name: row.name,
      sourceFileId: row.source_file_id,
      objectKey: row.object_key,
      queued: row.queued === 1,
    });
  }
  return outdated;
}

/**
 * Sends the refreshes again that have waited for long: their message may never have reached the
 * queue. One that still waits there only runs once, because an item is claimed before it runs.
 */
async function resendStalledRefreshes(lib: LibraryDurableObject): Promise<number> {
  const commands = [
    ...lib.sql.exec<{ command: string }>(
      `SELECT command.command
         FROM job_commands AS command
         JOIN job_items AS item ON item.item_id = command.item_id
        WHERE item.status = 'pending' AND item.updated_at < ?
          AND json_extract(command.command, '$.imageRefreshPlan.imageId') IS NOT NULL
        ORDER BY command.item_id LIMIT ?`,
      Date.now() - STALLED_AFTER_MS,
      REFRESHES_PER_REPAIR,
    ),
  ].map((row) => TransformCommandSchema.parse(JSON.parse(row.command)));
  await sendTransforms(lib.env, commands);
  return commands.length;
}

/**
 * Queues the outdated images that are not queued yet to be rendered again from their originals, in
 * one job the server's transcoder (or a local transcoder when `executor` is `"local"`) runs.
 */
export async function queueImageRefreshes(
  lib: LibraryDurableObject,
  images: readonly OutdatedImage[],
  executor: "cloud" | "local" = "cloud",
): Promise<{ count: number; jobId: string | null }> {
  const waiting = images.filter(({ queued }) => !queued).slice(0, REFRESHES_PER_REPAIR);
  const resent = executor === "cloud" ? await resendStalledRefreshes(lib) : 0;
  if (waiting.length === 0) {
    return {
      count: resent,
      jobId: null,
    };
  }
  const jobId = uuidV7();
  const now = new Date().toISOString();
  const items: unknown[] = [];
  const artifacts: unknown[] = [];
  const commands: TransformCommand[] = [];
  for (const image of waiting) {
    const itemId = uuidV7();
    const variants = planImageVariants(image.userId, image.imageId, "input", {
      refresh: true,
    });
    commands.push(
      TransformCommandSchema.parse({
        schemaVersion: 1,
        idempotencyKey: `image-refresh:${image.userId}:${image.imageId}:${jobId}`,
        userId: image.userId,
        jobId,
        itemId,
        sourceFileId: image.sourceFileId,
        sourceObjectKey: image.objectKey,
        executor,
        artifacts: variants,
        imageRefreshPlan: {
          imageId: image.imageId,
        },
      }),
    );
    items.push({
      id: itemId,
      jobId,
      sourceFileId: image.sourceFileId,
      filename: image.name,
      status: "pending",
      attempt: 0,
      artifactIds: variants.map(({ artifactId }) => artifactId),
      error: null,
      revision: 0,
      updatedAt: now,
    });
    artifacts.push(
      ...variants.map(({ artifactId }) => ({
        id: artifactId,
        itemId,
        kind: "image",
        status: "planned",
        objectKey: null,
        error: null,
        revision: 0,
        updatedAt: now,
      })),
    );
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
    artifacts,
    commands,
    idempotencyKey: `image-refresh:${jobId}`,
  });
  if (!created.ok) {
    throw new Error(`Image refresh job was not created: ${created.message}`);
  }
  if (executor === "cloud") {
    await sendTransforms(lib.env, commands);
  }
  return {
    count: resent + waiting.length,
    jobId,
  };
}

/**
 * Replaces an image's variants with those a refresh rendered. A source narrower than a planned
 * width renders at its own width for each wider one, so only the widest plan of each size is
 * kept. If the image was deleted meanwhile, what was rendered for it is deleted too.
 */
export function refreshImage(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artifacts: readonly CompletedArtifact[],
  now: string,
  sourceImage?: SourceImageInfo,
): void {
  const { imageId } = command.imageRefreshPlan!;
  const results = new Map(artifacts.map((artifact) => [artifact.artifactId, artifact]));
  const renditions = command.artifacts.flatMap((planned) => {
    const result = results.get(planned.artifactId);
    return planned.spec.kind === "image" &&
      result?.outcome === "ready" &&
      result.objectKey !== undefined &&
      result.byteSize !== undefined &&
      result.sha256 !== undefined &&
      result.crc32 !== undefined &&
      result.width !== undefined &&
      result.height !== undefined
      ? [
          {
            planned,
            spec: planned.spec,
            result: {
              objectKey: result.objectKey,
              byteSize: result.byteSize,
              sha256: result.sha256,
              crc32: result.crc32,
              width: result.width,
              height: result.height,
              placeholder: result.placeholder,
            },
          },
        ]
      : [];
  });
  const rendered = renditions.map(({ result }) => result.objectKey);
  const imageRow = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities WHERE entity_type = 'image' AND entity_id = ? AND deleted = 0`,
      imageId,
    ),
  ][0];
  const image = imageRow ? projectEntity(lib, imageRow) : null;
  if (image?.entityType !== "image" || renditions.length === 0) {
    discardObjects(lib, rendered, "replaced_variant");
    return;
  }
  const kept = new Map<string, (typeof renditions)[number]>();
  for (const rendition of renditions) {
    const size = `${String(rendition.result.width)}x${String(rendition.result.height)}`;
    const other = kept.get(size);
    if (!other || rendition.spec.width > other.spec.width) {
      kept.set(size, rendition);
    }
  }
  const keptRenditions = new Set(kept.values());
  discardObjects(
    lib,
    renditions
      .filter((rendition) => !keptRenditions.has(rendition))
      .map(({ result }) => result.objectKey),
    "duplicate_variant",
  );
  const old = [
    ...lib.sql.exec<{ variant_id: string; object_key: string }>(
      `SELECT variant.variant_id, variant.blob_object_key AS object_key
         FROM image_variants AS variant
        WHERE variant.image_id = ? AND ${LIVE_VARIANT}`,
      imageId,
    ),
  ];
  for (const { variant_id } of old) {
    const receipt = applyMutationInTransaction(
      lib,
      OfflineMutationEnvelopeSchema.parse({
        mutationId: uuidV7(),
        deviceId: command.itemId,
        userId: command.userId,
        baseRevision: currentRevision(lib),
        createdAt: now,
        operation: {
          type: "delete",
          entityType: "imageVariant",
          entityId: variant_id,
        },
      }),
      command.userId,
    ) as { outcome?: string };
    if (!["applied", "duplicate"].includes(receipt.outcome ?? "")) {
      throw new Error(`Failed to replace imageVariant:${variant_id}`);
    }
  }
  discardObjects(
    lib,
    old.map(({ object_key }) => object_key),
    "replaced_variant",
  );
  const widest = [...keptRenditions]
    .map(({ result }) => result)
    .reduce((largest, result) =>
      result.width * result.height > largest.width * largest.height ? result : largest,
    );
  const sourceRow = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities WHERE entity_type = 'sourceFile' AND entity_id = ? AND deleted = 0`,
      command.sourceFileId,
    ),
  ][0];
  const sourceFile = sourceRow ? projectEntity(lib, sourceRow) : null;
  materializeEntities(
    lib,
    command,
    [
      ...(sourceFile?.entityType === "sourceFile" && sourceImage && !sourceFile.image
        ? [{ ...sourceFile, image: sourceImage, updatedAt: now }]
        : []),
      {
        ...image,
        width: sourceImage?.width ?? widest.width,
        height: sourceImage?.height ?? widest.height,
        ...(widest.placeholder ? { placeholder: widest.placeholder } : {}),
        updatedAt: now,
      },
      ...[...keptRenditions].map(({ planned, spec, result }) => ({
        entityType: "imageVariant",
        id: planned.variantId,
        userId: command.userId,
        imageId,
        purpose: spec.width <= 480 ? "thumbnail" : "artwork",
        format: spec.format,
        mediaType: mediaTypeForFormat(spec.format),
        objectKey: result.objectKey,
        byteSize: result.byteSize,
        sha256: result.sha256,
        crc32: result.crc32,
        width: result.width,
        height: result.height,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      })),
    ],
    now,
  );
}
