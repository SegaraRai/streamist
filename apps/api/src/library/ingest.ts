import {
  ArtistIdSchema,
  EntitySchema,
  TransformCommandSchema,
  mediaTypeForFormat,
  type AudioAnalysis,
  type Entity,
  type ImagePalette,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { resolveIngestCollectionIds } from "../uploads/ingest-plan.ts";
import { uuidV7 } from "../utils.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import { recomputeJob } from "./jobs.ts";
import { entityExists } from "./snapshot.ts";
import type { EntityRow } from "./types.ts";

export async function reconcileIngestIntegrity(
  lib: LibraryDurableObject,
  apply: boolean,
  entities: readonly Entity[],
): Promise<{
  terminalJobsMissingEntities: number;
  missingVariantObjects: number;
  missingSourceObjects: number;
  unreferencedArtifactObjects: number;
  requeuedJobs: number;
  queuedArtifactDeletions: number;
  objectScanTruncated: boolean;
}> {
  const knownEntityIds = new Set<string>();
  const deletedEntityIds = new Set<string>();
  for (const row of lib.sql.exec<{
    entity_type: string;
    entity_id: string;
    deleted: number;
  }>("SELECT entity_type, entity_id, deleted FROM entities")) {
    const key = `${row.entity_type}:${row.entity_id}`;
    knownEntityIds.add(key);
    if (row.deleted === 1) {
      deletedEntityIds.add(key);
    }
  }
  const activeObjectKeys = new Set(
    entities
      .filter(
        (
          entity,
        ): entity is Extract<
          Entity,
          { entityType: "sourceFile" | "audioVariant" | "imageVariant" }
        > =>
          entity.entityType === "sourceFile" ||
          entity.entityType === "audioVariant" ||
          entity.entityType === "imageVariant",
      )
      .map((entity) => entity.objectKey)
      .filter((key): key is string => typeof key === "string"),
  );
  const artifactRows = [
    ...lib.sql.exec<{
      object_key: string;
      item_id: string;
      item_status: string;
      job_id: string;
      job_status: string;
      command: string;
    }>(
      `SELECT a.object_key, a.item_id, ji.status AS item_status,
              j.job_id, j.status AS job_status, j.command
         FROM artifacts a
         JOIN job_items ji ON ji.item_id = a.item_id
         JOIN jobs j ON j.job_id = ji.job_id
        WHERE a.status = 'ready' AND a.object_key IS NOT NULL
        ORDER BY a.updated_at DESC
        LIMIT 501`,
    ),
  ];
  let objectScanTruncated = artifactRows.length > 500;
  const scannedArtifacts = artifactRows.slice(0, 500);
  const objectExists = new Map<string, boolean>();
  const artifactObjectKeys = [...new Set(scannedArtifacts.map((row) => row.object_key))];
  for (let offset = 0; offset < artifactObjectKeys.length; offset += 20) {
    const batch = artifactObjectKeys.slice(offset, offset + 20);
    const heads = await Promise.all(batch.map((objectKey) => lib.env.MEDIA.head(objectKey)));
    for (const [index, objectKey] of batch.entries()) {
      objectExists.set(objectKey, Boolean(heads[index]));
    }
  }

  const commandsToRequeue = new Map<string, TransformCommand>();
  let unreferencedArtifactObjects = 0;
  let queuedArtifactDeletions = 0;
  const deletionKeys: string[] = [];
  for (const row of scannedArtifacts) {
    const exists = objectExists.get(row.object_key) ?? false;
    if (!activeObjectKeys.has(row.object_key) && exists) {
      unreferencedArtifactObjects += 1;
      const parsed = TransformCommandSchema.safeParse(JSON.parse(row.command));
      const planned = parsed.success
        ? parsed.data.artifacts.find((artifact) => artifact.destinationObjectKey === row.object_key)
        : undefined;
      if (row.item_status === "failed" || row.job_status === "failed") {
        deletionKeys.push(row.object_key);
        continue;
      }
      const plannedEntityType = planned?.spec.kind === "audio" ? "audioVariant" : "imageVariant";
      if (planned && deletedEntityIds.has(`${plannedEntityType}:${planned.variantId}`)) {
        deletionKeys.push(row.object_key);
        continue;
      }
      if (parsed.success) {
        commandsToRequeue.set(parsed.data.itemId, parsed.data);
      }
    }
  }

  let missingVariantObjects = 0;
  let remainingHeadBudget = Math.max(0, 500 - objectExists.size);
  for (const entity of entities) {
    if (entity.entityType !== "audioVariant" && entity.entityType !== "imageVariant") {
      continue;
    }
    let exists = objectExists.get(entity.objectKey);
    if (exists === undefined) {
      if (remainingHeadBudget === 0) {
        objectScanTruncated = true;
        continue;
      }
      exists = Boolean(await lib.env.MEDIA.head(entity.objectKey));
      objectExists.set(entity.objectKey, exists);
      remainingHeadBudget -= 1;
    }
    if (exists) {
      continue;
    }
    missingVariantObjects += 1;
    const row = artifactRows.find(({ object_key }) => object_key === entity.objectKey);
    if (!row) {
      continue;
    }
    const parsed = TransformCommandSchema.safeParse(JSON.parse(row.command));
    if (parsed.success) {
      commandsToRequeue.set(parsed.data.itemId, parsed.data);
    }
  }

  let terminalJobsMissingEntities = 0;
  const terminalRows = [
    ...lib.sql.exec<{ status: string; command: string }>(
      `SELECT status, command FROM jobs
        WHERE status IN ('succeeded', 'partially_succeeded')
        ORDER BY updated_at DESC
        LIMIT 501`,
    ),
  ];
  if (terminalRows.length > 500) {
    objectScanTruncated = true;
  }
  for (const row of terminalRows.slice(0, 500)) {
    const parsed = TransformCommandSchema.safeParse(JSON.parse(row.command));
    if (!parsed.success) {
      continue;
    }
    const command = parsed.data;
    const expected = [
      ...(command.ingestPlan?.artists.map((artist) => `artist:${artist.id}`) ?? []),
      ...(command.ingestPlan ? [`album:${command.ingestPlan.album.id}`] : []),
      ...(command.ingestPlan?.tracks.map((track) => `track:${track.id}`) ?? []),
      ...(command.imageIngestPlan ? [`image:${command.imageIngestPlan.imageId}`] : []),
      ...command.artifacts.map(
        (artifact) =>
          `${artifact.spec.kind === "audio" ? "audioVariant" : "imageVariant"}:${artifact.variantId}`,
      ),
    ];
    if (expected.some((key) => !knownEntityIds.has(key))) {
      terminalJobsMissingEntities += 1;
      commandsToRequeue.set(command.itemId, command);
    }
  }

  const sourceKeys = [
    ...new Set([...commandsToRequeue.values()].map((command) => command.sourceObjectKey)),
  ];
  const sourceExists = new Map<string, boolean>();
  for (let offset = 0; offset < sourceKeys.length; offset += 20) {
    const batch = sourceKeys.slice(offset, offset + 20);
    const heads = await Promise.all(batch.map((objectKey) => lib.env.MEDIA.head(objectKey)));
    for (const [index, objectKey] of batch.entries()) {
      sourceExists.set(objectKey, Boolean(heads[index]));
    }
  }
  let missingSourceObjects = 0;
  for (const [itemId, command] of commandsToRequeue) {
    if (sourceExists.get(command.sourceObjectKey)) {
      continue;
    }
    commandsToRequeue.delete(itemId);
    missingSourceObjects += 1;
  }

  if (apply && (commandsToRequeue.size > 0 || deletionKeys.length > 0)) {
    lib.ctx.storage.transactionSync(() => {
      for (const command of commandsToRequeue.values()) {
        const updatedAt = new Date().toISOString();
        lib.sql.exec(
          `UPDATE job_items
              SET status = 'pending',
                  payload = json_set(payload, '$.status', 'pending', '$.error', json('null'),
                                     '$.updatedAt', ?),
                  lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
            WHERE item_id = ?`,
          updatedAt,
          Date.now(),
          command.itemId,
        );
        lib.sql.exec(
          `UPDATE artifacts
              SET status = 'planned', object_key = NULL, checksum = NULL,
                  payload = json_set(payload, '$.status', 'planned', '$.objectKey', json('null'),
                                     '$.error', json('null'), '$.updatedAt', ?),
                  updated_at = ?
            WHERE item_id = ?`,
          updatedAt,
          Date.now(),
          command.itemId,
        );
        recomputeJob(lib, command.jobId);
      }
      for (const objectKey of new Set(deletionKeys)) {
        lib.sql.exec(
          `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
           VALUES (?, 'unreferenced_failed_artifact', 0, ?)
           ON CONFLICT(object_key) DO UPDATE SET
             reason = excluded.reason, attempt = 0,
             next_attempt_at = excluded.next_attempt_at,
             lease_owner = NULL, lease_expires_at = NULL,
             last_error = NULL, completed_at = NULL`,
          objectKey,
          Date.now(),
        );
        queuedArtifactDeletions += 1;
      }
    });
    for (const command of commandsToRequeue.values()) {
      await lib.env.TRANSFORM_QUEUE.send(command);
    }
    if (deletionKeys.length > 0) {
      wakeDeletionConsumer(lib);
    }
  }

  return {
    terminalJobsMissingEntities,
    missingVariantObjects,
    missingSourceObjects,
    unreferencedArtifactObjects,
    requeuedJobs: apply ? commandsToRequeue.size : 0,
    queuedArtifactDeletions: apply ? queuedArtifactDeletions : 0,
    objectScanTruncated,
  };
}

export function materializeIngest(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artifacts: Array<{
    outcome: "ready" | "failed" | "discarded";
    artifactId: string;
    objectKey?: string;
    byteSize?: number;
    sha256?: string;
    durationMs?: number;
    width?: number;
    height?: number;
    palette?: ImagePalette;
    analysis?: AudioAnalysis;
  }>,
  sourceMetadata?: TransformResult["sourceMetadata"],
): void {
  if (!command.ingestPlan && !command.imageIngestPlan) {
    return;
  }
  const now = new Date().toISOString();
  const sourceFileRow = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities
        WHERE entity_type = 'sourceFile' AND entity_id = ? AND deleted = 0`,
      command.sourceFileId,
    ),
  ][0];
  const sourceFile = sourceFileRow ? projectEntity(lib, sourceFileRow) : null;
  const sourceId = sourceFile?.entityType === "sourceFile" ? sourceFile.sourceId : null;
  const ready = new Map(
    artifacts
      .filter(
        (
          artifact,
        ): artifact is typeof artifact & {
          outcome: "ready";
          objectKey: string;
          byteSize: number;
          sha256: string;
        } =>
          artifact.outcome === "ready" &&
          typeof artifact.objectKey === "string" &&
          typeof artifact.byteSize === "number" &&
          typeof artifact.sha256 === "string",
      )
      .map((artifact) => [artifact.artifactId, artifact]),
  );
  const specs = new Map(command.artifacts.map((artifact) => [artifact.artifactId, artifact]));
  const entities: unknown[] = [];
  if (command.imageIngestPlan) {
    const ownerPlan = command.imageIngestPlan;
    let imageOwner =
      ownerPlan.owner ??
      (command.ingestPlan
        ? ({ type: "album", id: command.ingestPlan.album.id } as const)
        : undefined);
    if (!imageOwner && sourceId) {
      const relatedTrackRow = [
        ...lib.sql.exec<{ payload: string }>(
          `SELECT track.payload
             FROM entities AS track
             JOIN source_files AS source_file
               ON source_file.source_file_id = json_extract(track.payload, '$.sourceFileId')
             JOIN entities AS source_entity
               ON source_entity.entity_type = 'sourceFile'
              AND source_entity.entity_id = source_file.source_file_id
            WHERE track.entity_type = 'track' AND track.deleted = 0
              AND source_entity.deleted = 0
              AND source_file.source_id = ?
            LIMIT 1`,
          sourceId,
        ),
      ][0];
      const relatedTrack = relatedTrackRow
        ? EntitySchema.safeParse(JSON.parse(relatedTrackRow.payload))
        : null;
      if (relatedTrack?.success && relatedTrack.data.entityType === "track") {
        imageOwner = { type: "album", id: relatedTrack.data.albumId };
      }
    }
    const plannedImageArtifacts = command.artifacts.filter(
      (artifact) =>
        artifact.spec.kind === "image" &&
        (!command.imageIngestPlan?.artifactIds ||
          command.imageIngestPlan.artifactIds.includes(artifact.artifactId)),
    );
    const imageArtifacts = plannedImageArtifacts
      .map((artifact) => ({ planned: artifact, result: ready.get(artifact.artifactId) }))
      .filter(
        (
          pair,
        ): pair is typeof pair & {
          result: NonNullable<typeof pair.result> & { width: number; height: number };
        } =>
          pair.result !== undefined &&
          typeof pair.result.width === "number" &&
          typeof pair.result.height === "number",
      );
    if (
      imageArtifacts.length === 0 &&
      plannedImageArtifacts.every((artifact) => artifact.optional)
    ) {
      // An audio file without embedded artwork legitimately discards all
      // optional image artifacts while retaining the audio outputs.
    } else if (imageArtifacts.length !== plannedImageArtifacts.length) {
      throw new Error("Image transform results are missing dimensions");
    } else {
      if (!imageOwner) {
        throw new Error("Image owner was not found");
      }
      const dimensions = imageArtifacts
        .map(({ result }) => result)
        .reduce((largest, result) =>
          result.width * result.height > largest.width * largest.height ? result : largest,
        );
      if (!dimensions.palette) {
        throw new Error("Image transform result is missing its palette");
      }
      if (ownerPlan.role !== null) {
        const existingRoleRow = [
          ...lib.sql.exec<EntityRow>(
            `SELECT entity.entity_type, entity.entity_id, entity.payload,
                    entity.revision, entity.updated_at
               FROM images AS image
               JOIN entities AS entity
                 ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
              WHERE image.owner_type = ? AND image.owner_id = ? AND image.role = ?
                AND entity.deleted = 0`,
            imageOwner.type,
            imageOwner.id,
            ownerPlan.role,
          ),
        ][0];
        if (existingRoleRow && existingRoleRow.entity_id !== ownerPlan.imageId) {
          entities.push({ ...projectEntity(lib, existingRoleRow), role: null });
        }
      }
      entities.push({
        entityType: "image",
        id: ownerPlan.imageId,
        name: ownerPlan.name,
        owner: imageOwner,
        role: ownerPlan.role,
        sourceFileId: command.sourceFileId,
        width: dimensions.width,
        height: dimensions.height,
        palette: dimensions.palette,
        userId: command.userId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
      for (const { planned, result } of imageArtifacts) {
        if (planned.spec.kind !== "image") {
          continue;
        }
        entities.push({
          entityType: "imageVariant",
          id: planned.variantId,
          userId: command.userId,
          imageId: ownerPlan.imageId,
          purpose: planned.spec.width <= 480 ? "thumbnail" : "artwork",
          format: planned.spec.format,
          mediaType: mediaTypeForFormat(planned.spec.format),
          objectKey: result.objectKey,
          byteSize: result.byteSize,
          sha256: result.sha256,
          width: result.width,
          height: result.height,
          revision: 0,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    const ownerIsIngestAlbum =
      imageOwner?.type === "album" && imageOwner.id === command.ingestPlan?.album.id;
    if (imageArtifacts.length > 0 && imageOwner && !ownerIsIngestAlbum) {
      const ownerRow = [
        ...lib.sql.exec<EntityRow>(
          `SELECT entity_type, entity_id, payload, revision, updated_at
           FROM entities
          WHERE entity_type = ? AND entity_id = ? AND deleted = 0`,
          imageOwner.type,
          imageOwner.id,
        ),
      ][0];
      if (!ownerRow) {
        throw new Error("Image owner was not found");
      }
    }
  }
  if (!command.ingestPlan) {
    materializeEntities(lib, command, entities, now);
    return;
  }
  let ingestPlan = command.ingestPlan;
  if (ingestPlan.useSourceMetadata && sourceMetadata && ingestPlan.tracks.length === 1) {
    const artistName =
      sourceMetadata.artist ?? sourceMetadata.albumArtist ?? ingestPlan.artists[0]?.name;
    if (artistName) {
      const existing = [
        ...lib.sql.exec<{ payload: string }>(
          "SELECT payload FROM entities WHERE entity_type = 'artist' AND deleted = 0",
        ),
      ].map((row) => JSON.parse(row.payload) as Record<string, unknown>);
      const resolved = resolveIngestCollectionIds(
        existing,
        [artistName],
        sourceMetadata.albumArtist ?? null,
        uuidV7,
      );
      const artistId = ArtistIdSchema.parse(resolved.artistIds.get(artistName));
      const albumArtistId = ArtistIdSchema.parse(resolved.primaryArtistId);
      const track = ingestPlan.tracks[0];
      if (track) {
        ingestPlan = {
          ...ingestPlan,
          artists: [
            ...new Map(
              [...resolved.artistIds].map(([name, id]) => [
                id,
                { id: ArtistIdSchema.parse(id), name, sortName: null },
              ]),
            ).values(),
          ],
          album: {
            ...ingestPlan.album,
            title: sourceMetadata.album ?? ingestPlan.album.title,
            primaryArtistId: albumArtistId,
            artistIds: [albumArtistId],
          },
          tracks: [
            {
              ...track,
              title: sourceMetadata.title ?? track.title,
              primaryArtistId: artistId,
              artistIds: [artistId],
              trackNumber: sourceMetadata.trackNumber ?? track.trackNumber,
              discNumber: sourceMetadata.discNumber ?? track.discNumber,
              genre: sourceMetadata.genre ?? track.genre,
              releaseDate: sourceMetadata.releaseDate ?? track.releaseDate,
              comment: sourceMetadata.comment ?? track.comment,
              isrc: sourceMetadata.isrc ?? track.isrc,
              songwriter: sourceMetadata.songwriter ?? track.songwriter,
            },
          ],
        };
      }
    }
  }
  entities.push(
    ...ingestPlan.artists
      .filter((artist) => !entityExists(lib, "artist", artist.id))
      .map((artist) => ({
        entityType: "artist",
        ...artist,
        userId: command.userId,
        description: "",
        revision: 0,
        createdAt: now,
        updatedAt: now,
      })),
  );
  const existingAlbumRow = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities WHERE entity_type = 'album' AND entity_id = ? AND deleted = 0`,
      ingestPlan.album.id,
    ),
  ][0];
  if (!existingAlbumRow && ingestPlan.targetAlbumId) {
    throw new Error("Target album no longer exists");
  }
  if (!existingAlbumRow) {
    entities.push({
      entityType: "album",
      ...ingestPlan.album,
      credits: ingestPlan.album.artistIds.map((artistId) => ({
        artistId,
        role: "primary",
      })),
      userId: command.userId,
      sortTitle: null,
      description: "",
      catalog: ingestPlan.album.catalog,
      songwriter: ingestPlan.album.songwriter,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
  for (const track of ingestPlan.tracks) {
    const resolvedDurationMs =
      track.artifactIds
        .map((artifactId) => ready.get(artifactId)?.durationMs)
        .find((duration): duration is number => typeof duration === "number") ?? track.durationMs;
    const audioVariantIds = track.artifactIds
      .filter((artifactId) => ready.has(artifactId))
      .map((artifactId) => {
        const spec = specs.get(artifactId);
        return spec?.spec.kind === "audio" ? spec.variantId : undefined;
      })
      .filter((variantId): variantId is NonNullable<typeof variantId> => Boolean(variantId));
    entities.push({
      entityType: "track",
      id: track.id,
      userId: command.userId,
      title: track.title,
      sortTitle: null,
      albumId: ingestPlan.album.id,
      primaryArtistId: track.primaryArtistId,
      credits: track.artistIds.map((artistId) => ({ artistId, role: "primary" })),
      sourceFileId: command.sourceFileId,
      audioVariantIds,
      discNumber: ingestPlan.discNumber ?? track.discNumber,
      trackNumber: track.trackNumber,
      durationMs: resolvedDurationMs,
      comment: track.comment,
      lyrics: null,
      releaseDate: track.releaseDate
        ? {
            value: track.releaseDate,
            precision: /^\d{4}-01-01$/.test(track.releaseDate)
              ? "year"
              : /^\d{4}-\d{2}-01$/.test(track.releaseDate)
                ? "month"
                : "day",
            displayText: null,
          }
        : null,
      genre: track.genre,
      bpm: null,
      sensitive: false,
      isrc: track.isrc,
      songwriter: track.songwriter,
      cueRange:
        track.artifactIds.map((id) => specs.get(id)?.spec).find((spec) => spec?.kind === "audio")
          ?.cueRange ?? null,
      sourceTags: sourceMetadata,
      cueFlags: track.cueFlags,
      pregapFrames: track.pregapFrames,
      postgapFrames: track.postgapFrames,
      cueGapPolicy: track.gapPolicy,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
    for (const artifactId of track.artifactIds) {
      const result = ready.get(artifactId);
      const planned = specs.get(artifactId);
      if (!result || !planned || planned.spec.kind !== "audio") {
        continue;
      }
      entities.push({
        entityType: "audioVariant",
        id: planned.variantId,
        userId: command.userId,
        trackId: track.id,
        purpose: planned.spec.qualityTier === "high" ? "download" : "stream",
        format: planned.spec.format,
        mediaType: mediaTypeForFormat(planned.spec.format),
        objectKey: result.objectKey,
        byteSize: result.byteSize,
        sha256: result.sha256,
        durationMs: result.durationMs ?? resolvedDurationMs,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  // A range's analysis rides on one of its outputs; every output of a track shares a range.
  // It is stored first because a track cannot be stored without one.
  for (const track of ingestPlan.tracks) {
    const analysis = track.artifactIds
      .map((artifactId) => ready.get(artifactId)?.analysis)
      .find((candidate) => candidate !== undefined);
    if (!analysis) {
      throw new Error(`Transcoder returned no audio analysis for track ${track.id}`);
    }
    storeTrackAnalysis(lib, track.id, analysis);
  }
  materializeEntities(lib, command, entities, now);
}
