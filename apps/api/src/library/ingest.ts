import {
  ArtistIdSchema,
  EntitySchema,
  TransformCommandSchema,
  ingestContributors,
  mediaTypeForFormat,
  sameReleaseDate,
  type Album,
  type AudioAnalysis,
  type Entity,
  type ImagePalette,
  type RawSourceTag,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { storeTrackAnalysis } from "./analysis.ts";
import { resolveLibraryArtistNames } from "./artist-names.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import { recomputeJob } from "./jobs.ts";
import { entityExists } from "./snapshot.ts";
import type { EntityRow } from "./types.ts";

/** Drops repeats: names that differ only in width or case are one artist. */
function uniqueCredits<T extends { artistId: string; role: string }>(credits: readonly T[]): T[] {
  return credits.filter(
    (credit, index) =>
      credits.findIndex(
        ({ artistId, role }) => artistId === credit.artistId && role === credit.role,
      ) === index,
  );
}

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

/** A transform result's artifact; only a ready one has an object. */
export interface CompletedArtifact {
  outcome: "ready" | "failed" | "discarded";
  artifactId: string;
  objectKey?: string | undefined;
  byteSize?: number | undefined;
  sha256?: string | undefined;
  crc32?: number | undefined;
  durationMs?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  palette?: ImagePalette | undefined;
  analysis?: AudioAnalysis | undefined;
}

/**
 * The album's discs once the disc the tracks land on carries a catalog number. A catalog already
 * on that disc is kept; the discs come back unchanged when there is nothing to add.
 */
export function withDiscCatalog(
  discs: Album["discs"],
  discNumber: number,
  catalog: string | null,
): Album["discs"] {
  if (!catalog) {
    return discs;
  }
  const disc = discs.find((candidate) => candidate.discNumber === discNumber);
  if (disc?.catalog) {
    return discs;
  }
  return disc
    ? discs.map((candidate) => (candidate === disc ? { ...candidate, catalog } : candidate))
    : [...discs, { discNumber, title: null, catalog }].toSorted(
        (left, right) => left.discNumber - right.discNumber,
      );
}

/**
 * Keeps every tag a file carried, including those no field covers, so that a field added later
 * can be filled without reading the files again. They are beside the entities because nothing
 * syncs or shows them.
 */
export function storeSourceFileTags(
  lib: LibraryDurableObject,
  sourceFileId: string,
  tags: readonly RawSourceTag[] | undefined,
): void {
  if (!tags?.length || !entityExists(lib, "sourceFile", sourceFileId)) {
    return;
  }
  lib.sql.exec(
    `INSERT INTO source_file_tags(source_file_id, tags) VALUES (?, ?)
     ON CONFLICT(source_file_id) DO UPDATE SET tags = excluded.tags`,
    sourceFileId,
    JSON.stringify(tags),
  );
}

/**
 * Gives the source file the digests the transcoder measured, so every file whose ingest
 * succeeded has both.
 */
export function recordSourceDigests(
  lib: LibraryDurableObject,
  command: TransformCommand,
  source: TransformResult["source"],
): void {
  const row = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at
         FROM entities
        WHERE entity_type = 'sourceFile' AND entity_id = ? AND deleted = 0`,
      command.sourceFileId,
    ),
  ][0];
  const sourceFile = row ? projectEntity(lib, row) : null;
  if (
    sourceFile?.entityType !== "sourceFile" ||
    (sourceFile.sha256 === source.sha256 && sourceFile.crc32 === source.crc32)
  ) {
    return;
  }
  materializeEntities(
    lib,
    command,
    [{ ...sourceFile, sha256: source.sha256, crc32: source.crc32 }],
    new Date().toISOString(),
  );
}

export function materializeIngest(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artifacts: readonly CompletedArtifact[],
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
          crc32: number;
        } =>
          artifact.outcome === "ready" &&
          typeof artifact.objectKey === "string" &&
          typeof artifact.byteSize === "number" &&
          typeof artifact.sha256 === "string" &&
          typeof artifact.crc32 === "number",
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
      // A source narrower than a planned width renders at its own width for each wider one; only
      // the widest plan of each size is kept, and the copies are deleted.
      const plannedWidth = ({ planned }: (typeof imageArtifacts)[number]) =>
        planned.spec.kind === "image" ? planned.spec.width : 0;
      const keptBySize = new Map<string, (typeof imageArtifacts)[number]>();
      for (const artifact of imageArtifacts) {
        const size = `${String(artifact.result.width)}x${String(artifact.result.height)}`;
        const kept = keptBySize.get(size);
        if (!kept || plannedWidth(artifact) > plannedWidth(kept)) {
          keptBySize.set(size, artifact);
        }
      }
      const kept = new Set(keptBySize.values());
      const copies = imageArtifacts.filter((artifact) => !kept.has(artifact));
      for (const { result } of copies) {
        lib.sql.exec(
          `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
           VALUES (?, 'duplicate_variant', 0, ?)
           ON CONFLICT(object_key) DO NOTHING`,
          result.objectKey,
          Date.now(),
        );
      }
      if (copies.length > 0) {
        wakeDeletionConsumer(lib);
      }
      for (const { planned, result } of imageArtifacts.filter((artifact) => kept.has(artifact))) {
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
          crc32: result.crc32,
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
  let lyrics: string | null = null;
  let bpm: number | null = null;
  const { lyrics: sourceLyrics, ...sourceTags } = sourceMetadata ?? {};
  const [plannedTrack] = ingestPlan.tracks;
  if (
    ingestPlan.useSourceMetadata &&
    sourceMetadata &&
    plannedTrack &&
    ingestPlan.tracks.length === 1
  ) {
    // A lone file without a CUE sheet describes itself better than its filename does.
    const { artist, albumArtist, songwriter, composer, lyricist } = sourceMetadata;
    const trackArtists = sourceMetadata.artists ?? (artist ? [artist] : []);
    const albumArtists = sourceMetadata.albumArtists ?? (albumArtist ? [albumArtist] : []);
    const trackArtistNames = trackArtists.length ? trackArtists : albumArtists;
    const albumArtistNames = albumArtists.length ? albumArtists : trackArtists;
    const contributors = ingestContributors({
      songwriter: sourceMetadata.songwriters ?? songwriter,
      composer: sourceMetadata.composers ?? composer,
      lyricist: sourceMetadata.lyricists ?? lyricist,
    });
    lyrics = sourceLyrics ?? null;
    bpm = sourceMetadata.bpm ?? null;
    ingestPlan = {
      ...ingestPlan,
      album: {
        ...ingestPlan.album,
        title: sourceMetadata.album ?? ingestPlan.album.title,
        artistNames: albumArtistNames.length ? albumArtistNames : ingestPlan.album.artistNames,
      },
      tracks: [
        {
          ...plannedTrack,
          title: sourceMetadata.title ?? plannedTrack.title,
          artistNames: trackArtistNames.length ? trackArtistNames : plannedTrack.artistNames,
          trackNumber: sourceMetadata.trackNumber ?? plannedTrack.trackNumber,
          discNumber: sourceMetadata.discNumber ?? plannedTrack.discNumber,
          genre: sourceMetadata.genre ?? plannedTrack.genre,
          releaseDate: sourceMetadata.releaseDate ?? plannedTrack.releaseDate,
          comment: sourceMetadata.comment ?? plannedTrack.comment,
          isrc: sourceMetadata.isrc ?? plannedTrack.isrc,
          contributors: contributors.length ? contributors : plannedTrack.contributors,
        },
      ],
    };
  }
  // Names become artists here, inside the import's transaction: an artist made by an earlier
  // ingest or by hand is found, and one name never becomes two artists.
  const artistIds = resolveLibraryArtistNames(lib, [
    ...ingestPlan.album.artistNames,
    ...ingestPlan.tracks.flatMap((track) => [
      ...track.artistNames,
      ...track.contributors.map(({ name }) => name),
    ]),
  ]);
  const artistId = (name: string) => ArtistIdSchema.parse(artistIds.get(name));
  const newArtists = new Map<string, string>();
  for (const [name, id] of artistIds) {
    if (!newArtists.has(id) && !entityExists(lib, "artist", id)) {
      newArtists.set(id, name);
    }
  }
  entities.push(
    ...[...newArtists].map(([id, name]) => ({
      entityType: "artist",
      id,
      name,
      sortName: null,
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
  const discNumber = ingestPlan.discNumber ?? ingestPlan.tracks[0]?.discNumber ?? 1;
  // An album takes the first date its sources give; a track keeps its own only when it differs.
  const sourceReleaseDate =
    ingestPlan.tracks.find((track) => track.releaseDate)?.releaseDate ?? null;
  let albumReleaseDate = sourceReleaseDate;
  if (!existingAlbumRow) {
    const { artistNames, ...album } = ingestPlan.album;
    entities.push({
      entityType: "album",
      ...album,
      credits: uniqueCredits(
        artistNames.map((name) => ({ artistId: artistId(name), role: "primary" })),
      ),
      discs: withDiscCatalog([], discNumber, ingestPlan.discCatalog),
      releaseDate: albumReleaseDate,
      userId: command.userId,
      sortTitle: null,
      description: "",
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    const album = projectEntity(lib, existingAlbumRow);
    if (album.entityType === "album") {
      const discs = withDiscCatalog(album.discs, discNumber, ingestPlan.discCatalog);
      albumReleaseDate = album.releaseDate ?? sourceReleaseDate;
      if (discs !== album.discs || albumReleaseDate !== album.releaseDate) {
        entities.push({ ...album, discs, releaseDate: albumReleaseDate, updatedAt: now });
      }
    }
  }
  for (const track of ingestPlan.tracks) {
    const resolvedDurationMs =
      track.artifactIds
        .map((artifactId) => ready.get(artifactId)?.durationMs)
        .find((duration): duration is number => typeof duration === "number") ?? track.durationMs;
    entities.push({
      entityType: "track",
      id: track.id,
      userId: command.userId,
      title: track.title,
      sortTitle: null,
      albumId: ingestPlan.album.id,
      credits: uniqueCredits([
        ...track.artistNames.map((name) => ({ artistId: artistId(name), role: "primary" })),
        ...track.contributors.map(({ name, role, roleLabel }) => ({
          artistId: artistId(name),
          role,
          ...(roleLabel ? { roleLabel } : {}),
        })),
      ]),
      sourceFileId: command.sourceFileId,
      discNumber: ingestPlan.discNumber ?? track.discNumber,
      trackNumber: track.trackNumber,
      durationMs: resolvedDurationMs,
      comment: track.comment,
      lyrics,
      releaseDate:
        !track.releaseDate || sameReleaseDate(track.releaseDate, albumReleaseDate)
          ? null
          : track.releaseDate,
      genre: track.genre,
      bpm,
      isrc: track.isrc,
      cueRange:
        track.artifactIds.map((id) => specs.get(id)?.spec).find((spec) => spec?.kind === "audio")
          ?.cueRange ?? null,
      sourceTags: sourceMetadata ? sourceTags : null,
      cueFlags: track.cueFlags,
      pregapFrames: track.pregapFrames,
      postgapFrames: track.postgapFrames,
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
        crc32: result.crc32,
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
