import {
  ArtistCreditsSchema,
  ArtistIdSchema,
  EntitySchema,
  OfflineMutationEnvelopeSchema,
  TransformCommandSchema,
  embeddedPicturePlan,
  embeddedPicturePlans,
  imageLimit,
  ingestContributors,
  mediaTypeForFormat,
  plannedArtifacts,
  sameReleaseDate,
  uploadMediaType,
  type Album,
  type AudioAnalysis,
  type Entity,
  type ImagePalette,
  type RawSourceTag,
  type Track,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";

import { sendTransforms } from "../jobs/queue-send.ts";
import { uuidV7 } from "../utils.ts";
import { albumFromTags } from "./album-tags.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import { unusedArtistIds } from "./artist-cleanup.ts";
import { resolveLibraryArtistNames } from "./artist-names.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { materializeEntities, projectEntity } from "./entities.ts";
import { refreshImage } from "./image-refresh.ts";
import { recomputeJob } from "./jobs.ts";
import { entityExists } from "./snapshot.ts";
import { currentRevision } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";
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

/**
 * Outputs an import deletes on purpose: copies of an image at a size it already has, pictures the
 * album already has or has no room for, pictures that cannot be shown, and variants a refresh
 * replaced. Their jobs succeeded without them.
 */
const DISCARDED_ON_PURPOSE = `SELECT object_key FROM deletion_outbox
  WHERE reason IN (
    'duplicate_variant', 'duplicate_image', 'image_limit', 'unusable_picture', 'replaced_variant'
  )`;

/** How many finished files a check gives expectations that they were finished without. */
const EXPECTATIONS_RECORDED_PER_CHECK = 300;

/**
 * Records what a finished file should have made: its album and tracks, the images whose outputs
 * are ready, and its ready audio variants, as [entityType, entityId] pairs. Without a command,
 * that of an item that no longer parses, it records nothing to look for.
 */
export function recordIngestExpectations(
  lib: LibraryDurableObject,
  command: TransformCommand | null,
  item?: { item_id?: string },
): void {
  const itemId = command?.itemId ?? item?.item_id;
  if (!itemId) {
    return;
  }
  const expected: [string, string][] = [];
  if (command) {
    // A file without artwork has no image, and an image has no variant for sizes it repeats.
    const readyArtifacts = new Set(
      [
        ...lib.sql.exec<{ artifact_id: string }>(
          `SELECT artifact_id FROM artifacts
            WHERE item_id = ? AND status = 'ready'
              AND object_key NOT IN (${DISCARDED_ON_PURPOSE})`,
          itemId,
        ),
      ].map((row) => row.artifact_id),
    );
    const ready = command.artifacts.filter(({ artifactId }) => readyArtifacts.has(artifactId));
    if (command.ingestPlan) {
      expected.push(["album", command.ingestPlan.album.id]);
      expected.push(
        ...command.ingestPlan.tracks.map((track): [string, string] => ["track", track.id]),
      );
    }
    if (command.imageIngestPlan && ready.some(({ spec }) => spec.kind === "image")) {
      expected.push(["image", command.imageIngestPlan.imageId]);
    }
    for (const plan of embeddedPicturePlans(command)) {
      if (
        [plan.original, ...plan.renditions].some(({ artifactId }) => readyArtifacts.has(artifactId))
      ) {
        expected.push(["image", plan.imageId]);
      }
    }
    for (const { spec, variantId } of ready) {
      if (spec.kind === "audio") {
        expected.push(["audioVariant", variantId]);
      }
    }
  }
  lib.sql.exec(
    `INSERT INTO ingest_expectations(item_id, entities) VALUES (?, ?)
     ON CONFLICT(item_id) DO UPDATE SET entities = excluded.entities`,
    itemId,
    JSON.stringify(expected),
  );
}

/** Every object the bucket holds for the user, read a page of a thousand keys at a time. */
async function storedObjectKeys(lib: LibraryDurableObject, userId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await lib.env.MEDIA.list({
      prefix: `users/${userId}/`,
      limit: 1_000,
      ...(cursor ? { cursor } : {}),
    });
    for (const object of page.objects) {
      keys.add(object.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/** The command of a job item, if it still parses. */
function itemCommand(lib: LibraryDurableObject, itemId: string): TransformCommand | undefined {
  const row = [
    ...lib.sql.exec<{ command: string }>(
      "SELECT command FROM job_commands WHERE item_id = ?",
      itemId,
    ),
  ][0];
  const parsed = row ? TransformCommandSchema.safeParse(JSON.parse(row.command)) : undefined;
  return parsed?.success ? parsed.data : undefined;
}

/**
 * Compares the library with the bucket and with what its finished imports made. Every object is
 * looked at, from a listing of the user's objects, and every finished file for the entities its
 * command should have made.
 */
export async function reconcileIngestIntegrity(
  lib: LibraryDurableObject,
  apply: boolean,
  entities: readonly Entity[],
  userId: string,
): Promise<{
  terminalJobsMissingEntities: number;
  missingVariantObjects: number;
  missingSourceObjects: number;
  unreferencedArtifactObjects: number;
  requeuedJobs: number;
  queuedArtifactDeletions: number;
  objectScanTruncated: boolean;
  jobScanTruncated: boolean;
}> {
  const deletedEntityIds = new Set(
    [
      ...lib.sql.exec<{ entity_type: string; entity_id: string }>(
        "SELECT entity_type, entity_id FROM entities WHERE deleted = 1",
      ),
    ].map((row) => `${row.entity_type}:${row.entity_id}`),
  );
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
  // Commands are read only for the few items that need one: they are large.
  const artifactRows = [
    ...lib.sql.exec<{
      object_key: string;
      item_id: string;
      item_status: string;
      job_status: string;
    }>(
      `SELECT a.object_key, a.item_id, ji.status AS item_status, j.status AS job_status
         FROM artifacts a
         JOIN job_items ji ON ji.item_id = a.item_id
         JOIN jobs j ON j.job_id = ji.job_id
        WHERE a.status = 'ready' AND a.object_key IS NOT NULL
          AND a.object_key NOT IN (${DISCARDED_ON_PURPOSE})
          AND a.object_key NOT IN (SELECT object_key FROM trash_objects)`,
    ),
  ];
  // Files that finished before their expectations were recorded get them now, some at a time.
  const unrecorded = [
    ...lib.sql.exec<{ item_id: string; command: string }>(
      `SELECT ji.item_id, jc.command
         FROM job_items ji
         JOIN job_commands jc ON jc.item_id = ji.item_id
         JOIN jobs j ON j.job_id = ji.job_id
        WHERE ji.status = 'succeeded' AND j.status IN ('succeeded', 'partially_succeeded')
          AND NOT EXISTS (SELECT 1 FROM ingest_expectations e WHERE e.item_id = ji.item_id)
        LIMIT ?`,
      EXPECTATIONS_RECORDED_PER_CHECK + 1,
    ),
  ];
  const jobScanTruncated = unrecorded.length > EXPECTATIONS_RECORDED_PER_CHECK;
  lib.ctx.storage.transactionSync(() => {
    for (const row of unrecorded.slice(0, EXPECTATIONS_RECORDED_PER_CHECK)) {
      const parsed = TransformCommandSchema.safeParse(JSON.parse(row.command));
      // A command that no longer parses cannot say what it made; it is not read again.
      recordIngestExpectations(lib, parsed.success ? parsed.data : null, row);
    }
  });
  const itemsMissingEntities = [
    ...lib.sql.exec<{ item_id: string }>(
      `SELECT DISTINCT e.item_id
         FROM ingest_expectations e
         JOIN job_items ji ON ji.item_id = e.item_id
         JOIN jobs j ON j.job_id = ji.job_id
         JOIN json_each(e.entities) AS expected
        WHERE ji.status = 'succeeded' AND j.status IN ('succeeded', 'partially_succeeded')
          AND NOT EXISTS (
            SELECT 1 FROM entities x
             WHERE x.entity_type = json_extract(expected.value, '$[0]')
               AND x.entity_id = json_extract(expected.value, '$[1]')
          )`,
    ),
  ].map((row) => row.item_id);
  // Everything above is read before the bucket is: while the check waits for it, other files may
  // finish, and what they make must not look missing or unused.
  const stored = await storedObjectKeys(lib, userId);
  const itemByObjectKey = new Map(artifactRows.map((row) => [row.object_key, row.item_id]));

  const commandsToRequeue = new Map<string, TransformCommand>();
  let unreferencedArtifactObjects = 0;
  let queuedArtifactDeletions = 0;
  const deletionKeys: string[] = [];
  for (const row of artifactRows) {
    if (activeObjectKeys.has(row.object_key) || !stored.has(row.object_key)) {
      continue;
    }
    unreferencedArtifactObjects += 1;
    if (row.item_status === "failed" || row.job_status === "failed") {
      deletionKeys.push(row.object_key);
      continue;
    }
    const command = itemCommand(lib, row.item_id);
    const planned = command
      ? plannedArtifacts(command).find(
          (artifact) => artifact.destinationObjectKey === row.object_key,
        )
      : undefined;
    const plannedEntityType = planned?.spec.kind === "audio" ? "audioVariant" : "imageVariant";
    if (planned && deletedEntityIds.has(`${plannedEntityType}:${planned.variantId}`)) {
      deletionKeys.push(row.object_key);
      continue;
    }
    if (command) {
      commandsToRequeue.set(command.itemId, command);
    }
  }

  let missingVariantObjects = 0;
  for (const entity of entities) {
    if (entity.entityType !== "audioVariant" && entity.entityType !== "imageVariant") {
      continue;
    }
    if (stored.has(entity.objectKey)) {
      continue;
    }
    missingVariantObjects += 1;
    const itemId = itemByObjectKey.get(entity.objectKey);
    const command = itemId ? itemCommand(lib, itemId) : undefined;
    if (command) {
      commandsToRequeue.set(command.itemId, command);
    }
  }

  let terminalJobsMissingEntities = 0;
  for (const itemId of itemsMissingEntities) {
    terminalJobsMissingEntities += 1;
    const command = itemCommand(lib, itemId);
    if (command) {
      commandsToRequeue.set(command.itemId, command);
    }
  }

  let missingSourceObjects = 0;
  for (const [itemId, command] of commandsToRequeue) {
    if (stored.has(command.sourceObjectKey)) {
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
    await sendTransforms(lib.env, [...commandsToRequeue.values()]);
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
    objectScanTruncated: false,
    jobScanTruncated,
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
  const sameDigests =
    sourceFile?.entityType === "sourceFile" &&
    sourceFile.sha256 === source.sha256 &&
    sourceFile.crc32 === source.crc32;
  const addsAudio = Boolean(source.audio);
  const addsImage = Boolean(source.image);
  if (
    sourceFile?.entityType !== "sourceFile" ||
    (sameDigests &&
      (!addsAudio || JSON.stringify(sourceFile.audio) === JSON.stringify(source.audio)) &&
      (!addsImage || JSON.stringify(sourceFile.image) === JSON.stringify(source.image)))
  ) {
    return;
  }
  materializeEntities(
    lib,
    command,
    [
      {
        ...sourceFile,
        sha256: source.sha256,
        crc32: source.crc32,
        ...(source.audio ? { audio: source.audio } : {}),
        ...(source.image ? { image: source.image } : {}),
      },
    ],
    new Date().toISOString(),
  );
}

/**
 * Deletes the artists an import credited on its album until its other files said otherwise, unless
 * something credits them now or anyone added to them.
 */
function deleteUnusedArtists(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artistIds: readonly string[],
): void {
  for (const artistId of unusedArtistIds(lib, artistIds)) {
    applyMutationInTransaction(
      lib,
      OfflineMutationEnvelopeSchema.parse({
        mutationId: uuidV7(),
        deviceId: command.itemId,
        userId: command.userId,
        baseRevision: currentRevision(lib),
        createdAt: new Date().toISOString(),
        operation: {
          type: "delete",
          entityType: "artist",
          entityId: artistId,
        },
      }),
      command.userId,
    );
  }
}

type ImageOwner = {
  type: "album" | "artist" | "playlist";
  id: string;
};

function imageEntity(lib: LibraryDurableObject, row: EntityRow | undefined) {
  const entity = row ? projectEntity(lib, row) : null;
  return entity?.entityType === "image" ? entity : null;
}

/** Another image of the owner whose original is the same picture. */
function imageWithPicture(
  lib: LibraryDurableObject,
  owner: ImageOwner,
  imageId: string,
  sha256: string,
) {
  return imageEntity(
    lib,
    [
      ...lib.sql.exec<EntityRow>(
        `SELECT entity.entity_type, entity.entity_id, entity.payload,
                entity.revision, entity.updated_at
           FROM images AS image
           JOIN entities AS entity
             ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
           JOIN source_files AS source
             ON source.source_file_id = image.source_file_id AND source.kind = 'image'
           JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
          WHERE image.owner_type = ? AND image.owner_id = ? AND image.image_id != ?
            AND entity.deleted = 0 AND blob.sha256 = ?
          ORDER BY image.image_id
          LIMIT 1`,
        owner.type,
        owner.id,
        imageId,
        sha256,
      ),
    ][0],
  );
}

export function discardObjects(
  lib: LibraryDurableObject,
  objectKeys: readonly string[],
  reason: string,
): void {
  for (const objectKey of objectKeys) {
    lib.sql.exec(
      `INSERT INTO deletion_outbox(object_key, reason, attempt, next_attempt_at)
       VALUES (?, ?, 0, ?)
       ON CONFLICT(object_key) DO NOTHING`,
      objectKey,
      reason,
      Date.now(),
    );
  }
  if (objectKeys.length > 0) {
    wakeDeletionConsumer(lib);
  }
}

/** Extensions of the picture types an embedded picture is stored as; others are untyped. */
const PICTURE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tif",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/jxl": "jxl",
};

/** What a picture is called beside its audio file's name, such as "front cover". */
function pictureLabel(kind: string | null, picture: number): string {
  const names: Record<string, string> = {
    media: "disc",
    leaflet: "leaflet page",
  };
  return kind && kind !== "other"
    ? (names[kind] ?? kind.replaceAll("_", " "))
    : `picture ${String(picture + 1)}`;
}

type Rendition = {
  planned: TransformCommand["artifacts"][number];
  result: {
    objectKey: string;
    byteSize: number;
    sha256: string;
    crc32: number;
    width: number;
    height: number;
    palette?: ImagePalette | undefined;
  };
};

/**
 * Adds an image with its renditions, unless the owner has one of the same picture already or no
 * room for more. Artwork embedded in a file never displaces other artwork, so a folder image wins
 * whichever finishes first. An embedded picture is stored as a source file of its own.
 */
function addImage(
  lib: LibraryDurableObject,
  command: TransformCommand,
  entities: unknown[],
  now: string,
  image: {
    owner: ImageOwner;
    imageId: string;
    name: string;
    role: "artwork" | "heroBackground" | null;
    embedded: boolean;
    sourceFileId: string;
    /** The picture as uploaded or embedded, to find the same one among the owner's images. */
    pictureSha256: string | undefined;
    sourceImageInfo?: TransformResult["source"]["image"];
    renditions: readonly Rendition[];
    original: {
      objectKey: string;
      byteSize: number;
      sha256: string;
      crc32: number;
      filename: string;
      mediaType: string;
      sourceId: string;
      parentSourceFileId: string;
    } | null;
  },
): void {
  const { owner, renditions, original } = image;
  const dimensions = renditions
    .map(({ result }) => result)
    .reduce((largest, result) =>
      result.width * result.height > largest.width * largest.height ? result : largest,
    );
  if (!dimensions.palette) {
    throw new Error("Image transform result is missing its palette");
  }
  // A source narrower than a planned width renders at its own width for each wider one; only the
  // widest plan of each size is kept, and the copies are deleted.
  const plannedWidth = ({ planned }: Rendition) =>
    planned.spec.kind === "image" ? planned.spec.width : 0;
  const keptBySize = new Map<string, Rendition>();
  for (const rendition of renditions) {
    const size = `${String(rendition.result.width)}x${String(rendition.result.height)}`;
    const kept = keptBySize.get(size);
    if (!kept || plannedWidth(rendition) > plannedWidth(kept)) {
      keptBySize.set(size, rendition);
    }
  }
  const kept = new Set(keptBySize.values());
  const allObjects = [
    ...(original ? [original.objectKey] : []),
    ...renditions.map(({ result }) => result.objectKey),
  ];
  // An import carries the same picture in every file that embeds it, and often beside them; the
  // owner keeps one.
  const same = image.pictureSha256
    ? imageWithPicture(lib, owner, image.imageId, image.pictureSha256)
    : null;
  const full =
    !same && image.embedded && imageCount(lib, owner, entities) >= imageLimit(owner.type);
  const holder = image.role === null ? null : roleHolder(lib, owner, image.role, image.imageId);
  const role = image.embedded && holder ? null : image.role;
  if (full) {
    discardObjects(lib, allObjects, "image_limit");
    return;
  }
  if (role !== null && holder && holder.id !== same?.id) {
    entities.push({
      ...holder,
      role: null,
    });
  }
  if (same) {
    discardObjects(lib, allObjects, "duplicate_image");
    if (role !== null && same.role !== role) {
      entities.push({
        ...same,
        role,
        updatedAt: now,
      });
    }
    return;
  }
  discardObjects(
    lib,
    renditions.filter((rendition) => !kept.has(rendition)).map(({ result }) => result.objectKey),
    "duplicate_variant",
  );
  if (original) {
    entities.push({
      entityType: "sourceFile",
      id: image.sourceFileId,
      sourceId: original.sourceId,
      userId: command.userId,
      kind: "image",
      filename: original.filename,
      mediaType: original.mediaType,
      byteSize: original.byteSize,
      sha256: original.sha256,
      crc32: original.crc32,
      objectKey: original.objectKey,
      parentSourceFileId: original.parentSourceFileId,
      ...(image.sourceImageInfo ? { image: image.sourceImageInfo } : {}),
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
  entities.push({
    entityType: "image",
    id: image.imageId,
    name: image.name,
    owner,
    role,
    sourceFileId: image.sourceFileId,
    width: image.sourceImageInfo?.width ?? dimensions.width,
    height: image.sourceImageInfo?.height ?? dimensions.height,
    palette: dimensions.palette,
    userId: command.userId,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  });
  for (const { planned, result } of kept) {
    if (planned.spec.kind !== "image") {
      continue;
    }
    entities.push({
      entityType: "imageVariant",
      id: planned.variantId,
      userId: command.userId,
      imageId: image.imageId,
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

/** The owner's images, with those this import is adding. */
function imageCount(lib: LibraryDurableObject, owner: ImageOwner, entities: readonly unknown[]) {
  const stored =
    [
      ...lib.sql.exec<{ count: number }>(
        `SELECT COUNT(*) AS count
         FROM images AS image
         JOIN entities AS entity
           ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
        WHERE image.owner_type = ? AND image.owner_id = ? AND entity.deleted = 0`,
        owner.type,
        owner.id,
      ),
    ][0]?.count ?? 0;
  const adding = entities.filter(
    (entity) =>
      (entity as { entityType?: string; createdAt?: string; revision?: number }).entityType ===
        "image" && (entity as { revision?: number }).revision === 0,
  ).length;
  return stored + adding;
}

/** Another image of the owner that has the role. */
function roleHolder(lib: LibraryDurableObject, owner: ImageOwner, role: string, imageId: string) {
  return imageEntity(
    lib,
    [
      ...lib.sql.exec<EntityRow>(
        `SELECT entity.entity_type, entity.entity_id, entity.payload,
                entity.revision, entity.updated_at
           FROM images AS image
           JOIN entities AS entity
             ON entity.entity_type = 'image' AND entity.entity_id = image.image_id
          WHERE image.owner_type = ? AND image.owner_id = ? AND image.role = ?
            AND image.image_id != ? AND entity.deleted = 0`,
        owner.type,
        owner.id,
        role,
        imageId,
      ),
    ][0],
  );
}

/** The tracks an import has already added to its album. */
function importedTracks(lib: LibraryDurableObject, sourceId: string, albumId: string) {
  return [
    ...lib.sql.exec<EntityRow>(
      `SELECT track.entity_type, track.entity_id, track.payload, track.revision, track.updated_at
         FROM entities AS track
         JOIN source_files AS source_file
           ON source_file.source_file_id = json_extract(track.payload, '$.sourceFileId')
        WHERE track.entity_type = 'track' AND track.deleted = 0
          AND json_extract(track.payload, '$.albumId') = ?
          AND source_file.source_id = ?`,
      albumId,
      sourceId,
    ),
  ].flatMap((row) => {
    const entity = projectEntity(lib, row);
    return entity.entityType === "track" ? [entity satisfies Track] : [];
  });
}

/** The credits earlier files of an import gave the album; a name no artist has matches nothing. */
function knownCredits(lib: LibraryDurableObject, artistNames: readonly string[]) {
  return uniqueCredits(
    [...resolveLibraryArtistNames(lib, artistNames).values()].map((artistId) => ({
      artistId,
      role: "primary",
    })),
  );
}

const creditKey = (credits: readonly { artistId: string; role: string }[]) =>
  JSON.stringify(credits.map(({ artistId, role }) => [artistId, role]));

export function materializeIngest(
  lib: LibraryDurableObject,
  command: TransformCommand,
  artifacts: readonly CompletedArtifact[],
  sourceMetadata?: TransformResult["sourceMetadata"],
  source?: TransformResult["source"],
  pictures?: TransformResult["pictures"],
): void {
  if (command.imageRefreshPlan) {
    refreshImage(lib, command, artifacts, new Date().toISOString(), source?.image);
    return;
  }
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
  const specs = new Map(
    plannedArtifacts(command).map((artifact) => [artifact.artifactId, artifact]),
  );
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
      addImage(lib, command, entities, now, {
        owner: imageOwner,
        imageId: ownerPlan.imageId,
        name: ownerPlan.name,
        role: ownerPlan.role,
        embedded: false,
        sourceFileId: command.sourceFileId,
        // An uploaded image is its own picture.
        pictureSha256: command.ingestPlan ? source?.sha256 : undefined,
        sourceImageInfo: source?.image,
        renditions: imageArtifacts,
        original: null,
      });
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
  if (command.ingestPlan && command.embeddedPictures) {
    const stem = (
      sourceFile?.entityType === "sourceFile" ? sourceFile.filename : "Artwork"
    ).replace(/\.[^.]+$/u, "");
    for (const picture of pictures ?? []) {
      const plan = embeddedPicturePlan(command, picture.picture);
      if (!plan) {
        continue;
      }
      const original = ready.get(plan.original.artifactId);
      const renditionIds = plan.renditions.map(({ artifactId }) => artifactId);
      const renditions = renditionIds.flatMap((artifactId) => {
        const result = ready.get(artifactId);
        const planned = specs.get(artifactId);
        return result && planned && result.width && result.height
          ? [{ planned, result: { ...result, width: result.width, height: result.height } }]
          : [];
      });
      if (!original || renditions.length !== renditionIds.length) {
        // The file embeds no such picture, or one that cannot be shown.
        discardObjects(
          lib,
          [original, ...renditions.map(({ result }) => result)].flatMap((result) =>
            result ? [result.objectKey] : [],
          ),
          "unusable_picture",
        );
        continue;
      }
      const label = pictureLabel(picture.kind, plan.picture);
      const extension = PICTURE_EXTENSIONS[picture.mediaType.toLowerCase()] ?? "bin";
      const filename = `${stem} ${label}.${extension}`;
      addImage(lib, command, entities, now, {
        owner: { type: "album", id: command.ingestPlan.album.id },
        imageId: plan.imageId,
        name: `${stem} ${label}`,
        // The first picture is the front cover when the file marks one.
        role: plan.picture === 0 ? "artwork" : null,
        embedded: true,
        sourceFileId: plan.sourceFileId,
        pictureSha256: picture.sha256,
        sourceImageInfo: picture.image,
        renditions,
        original: {
          ...original,
          filename,
          mediaType: uploadMediaType("image", filename, picture.mediaType),
          sourceId: sourceId!,
          parentSourceFileId: command.sourceFileId,
        },
      });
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
    const contributors = ingestContributors({
      songwriter: sourceMetadata.songwriters ?? songwriter,
      composer: sourceMetadata.composers ?? composer,
      lyricist: sourceMetadata.lyricists ?? lyricist,
    });
    lyrics = sourceLyrics ?? null;
    bpm = sourceMetadata.bpm ?? null;
    ingestPlan = {
      ...ingestPlan,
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
  // The files of an import finish in any order, so each one settles the album again from the tags
  // of all that did. An album chosen for the import, or named by a CUE sheet, is left as it is.
  const tagged =
    ingestPlan.useSourceMetadata && !ingestPlan.targetAlbumId && sourceId && plannedTrack
      ? {
          siblings: importedTracks(lib, sourceId, ingestPlan.album.id),
          track: {
            id: plannedTrack.id,
            discNumber: ingestPlan.discNumber ?? ingestPlan.tracks[0]!.discNumber,
            trackNumber: ingestPlan.tracks[0]!.trackNumber,
            sourceTags: sourceMetadata ? sourceTags : null,
          },
        }
      : null;
  const before = tagged ? albumFromTags(tagged.siblings, ingestPlan.album) : null;
  const after = tagged
    ? albumFromTags(
        [...tagged.siblings.filter(({ id }) => id !== tagged.track.id), tagged.track],
        ingestPlan.album,
      )
    : null;
  // Names become artists here, inside the import's transaction: an artist made by an earlier
  // ingest or by hand is found, and one name never becomes two artists.
  const replacePlaceholderAlbum =
    Boolean(existingAlbumRow) &&
    !ingestPlan.useSourceMetadata &&
    !ingestPlan.targetAlbumId &&
    ingestPlan.tracks.length > 0 &&
    Boolean(sourceId) &&
    importedTracks(lib, sourceId!, ingestPlan.album.id).length === 0;
  const artistIds = resolveLibraryArtistNames(lib, [
    ...(after?.artistNames ??
      (!existingAlbumRow || replacePlaceholderAlbum ? ingestPlan.album.artistNames : [])),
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
  const discNumber = ingestPlan.discNumber ?? ingestPlan.tracks[0]?.discNumber ?? 1;
  // An album takes the first date its sources give; a track keeps its own only when it differs.
  const sourceReleaseDate =
    after?.releaseDate ?? ingestPlan.tracks.find((track) => track.releaseDate)?.releaseDate ?? null;
  let albumReleaseDate = sourceReleaseDate;
  let replacedArtistIds: string[] = [];
  const primaryCredits = (names: readonly string[]) =>
    uniqueCredits(names.map((name) => ({ artistId: artistId(name), role: "primary" })));
  if (!existingAlbumRow) {
    entities.push({
      entityType: "album",
      id: ingestPlan.album.id,
      title: after?.title ?? ingestPlan.album.title,
      credits: primaryCredits(after?.artistNames ?? ingestPlan.album.artistNames),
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
      let { title, credits } = album;
      if (replacePlaceholderAlbum) {
        const settled = primaryCredits(ingestPlan.album.artistNames);
        if (creditKey(credits) !== creditKey(settled)) {
          replacedArtistIds = credits.map((credit) => credit.artistId);
          credits = ArtistCreditsSchema.parse(settled);
        }
        title = ingestPlan.album.title;
      }
      if (before && after && tagged) {
        // Only what the tags said so far is replaced; anything else was edited since.
        if (title === before.title) {
          title = after.title;
        }
        const settled = primaryCredits(after.artistNames);
        if (
          creditKey(credits) === creditKey(knownCredits(lib, before.artistNames)) &&
          creditKey(credits) !== creditKey(settled)
        ) {
          replacedArtistIds = credits.map((credit) => credit.artistId);
          credits = ArtistCreditsSchema.parse(settled);
        }
        if (album.releaseDate && sameReleaseDate(album.releaseDate, before.releaseDate)) {
          albumReleaseDate = after.releaseDate ?? album.releaseDate;
        }
        if (album.releaseDate && !sameReleaseDate(album.releaseDate, albumReleaseDate)) {
          // A track holds its date only where it differs from the album's.
          for (const track of tagged.siblings) {
            const releaseDate = track.releaseDate ?? album.releaseDate;
            if (track.sourceTags?.releaseDate && track.id !== tagged.track.id) {
              entities.push({
                ...track,
                releaseDate: sameReleaseDate(releaseDate, albumReleaseDate) ? null : releaseDate,
                updatedAt: now,
              });
            }
          }
        }
      }
      if (
        discs !== album.discs ||
        title !== album.title ||
        credits !== album.credits ||
        albumReleaseDate !== album.releaseDate
      ) {
        entities.push({
          ...album,
          title,
          credits,
          discs,
          releaseDate: albumReleaseDate,
          updatedAt: now,
        });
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
        bitrateKbps: planned.spec.bitrateKbps,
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
  deleteUnusedArtists(lib, command, replacedArtistIds);
}
