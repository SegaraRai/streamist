import {
  TransformCommandSchema,
  embeddedPicturePlan,
  embeddedPicturePlans,
  ingestContributors,
  plannedArtifacts,
  type RawSourceTag,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core/ingest";
import {
  ArtistCreditsSchema,
  OfflineMutationEnvelopeSchema,
  discRenumbering,
  sameReleaseDate,
  type Album,
  type ImagePalette,
  type Track,
} from "@streamist/core/library";
import { imageLimit } from "@streamist/core/limits";
import {
  mediaTypeForFormat,
  nameFromFilename,
  uploadMediaType,
  type AudioAnalysis,
} from "@streamist/core/media";
import { AlbumIdSchema, ArtistIdSchema } from "@streamist/core/primitives";
import { TEXT_MAX_LENGTH } from "@streamist/core/text";

import { uuidV7 } from "../utils.ts";
import { albumFromTags } from "./album-tags.ts";
import { storeTrackAnalysis } from "./analysis.ts";
import { unusedArtistIds } from "./artist-cleanup.ts";
import { resolveLibraryArtistNames } from "./artist-names.ts";
import { importedAttachments } from "./attachments.ts";
import { dispatchCloud } from "./cloud-jobs.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys, libraryEntity, materializeEntities } from "./entities.ts";
import { refreshImage } from "./image-refresh.ts";
import { commandValue } from "./job-records.ts";
import { recomputeJob } from "./jobs.ts";
import { applyInspectResult } from "./metadata-backfill.ts";
import countOwnerImages from "./queries/images/count-owner-images.sql";
import enqueueDiscardedObject from "./queries/ingest/enqueue-discarded-object.sql";
import enqueueUnreferencedArtifactDeletion from "./queries/ingest/enqueue-unreferenced-artifact-deletion.sql";
import findImageWithPicture from "./queries/ingest/find-image-with-picture.sql";
import findRelatedTrackBySource from "./queries/ingest/find-related-track-by-source.sql";
import findRoleHolder from "./queries/ingest/find-role-holder.sql";
import getArtifactItem from "./queries/ingest/get-artifact-item.sql";
import getItemCommand from "./queries/ingest/get-item-command.sql";
import isDeletedEntity from "./queries/ingest/is-deleted-entity.sql";
import listImportedTracks from "./queries/ingest/list-imported-tracks.sql";
import listItemsMissingEntities from "./queries/ingest/list-items-missing-entities.sql";
import listReadyArtifacts from "./queries/ingest/list-ready-artifacts.sql";
import listUnrecordedSucceededItems from "./queries/ingest/list-unrecorded-succeeded-items.sql";
import listUnreferencedArtifacts from "./queries/ingest/list-unreferenced-artifacts.sql";
import listVariantsBetween from "./queries/ingest/list-variants-between.sql";
import listVariantsOutside from "./queries/ingest/list-variants-outside.sql";
import requeueItemArtifacts from "./queries/ingest/requeue-item-artifacts.sql";
import requeueJobItem from "./queries/ingest/requeue-job-item.sql";
import upsertIngestExpectations from "./queries/ingest/upsert-ingest-expectations.sql";
import upsertSourceFileTags from "./queries/ingest/upsert-source-file-tags.sql";
import { mergedDiscNumbers, survivingId, survivingOwner } from "./redirects.ts";
import { currentRevision, entityExists } from "./store.ts";
import { applyMutationInTransaction } from "./sync.ts";

/** Deduplicates artist credits after name normalization (matching artistId, role, creditedAs, and roleLabel). */
function uniqueCredits<
  T extends {
    artistId: string;
    role: string;
    creditedAs?: string | null | undefined;
    roleLabel?: string | null | undefined;
  },
>(credits: readonly T[]): T[] {
  return credits.filter(
    (credit, index) =>
      credits.findIndex(
        ({ artistId, role, creditedAs, roleLabel }) =>
          artistId === credit.artistId &&
          role === credit.role &&
          (creditedAs ?? null) === (credit.creditedAs ?? null) &&
          (roleLabel ?? null) === (credit.roleLabel ?? null),
      ) === index,
  );
}

/** Maximum legacy completed items backfilled with ingest expectations per integrity check. */
const EXPECTATIONS_RECORDED_PER_CHECK = 300;

/**
 * Records the expected `[entityType, entityId]` pairs produced by a completed job item (album,
 * tracks, ready images, and ready audio variants). Records an empty list if the command no longer parses.
 */
export function recordIngestExpectations(
  lib: LibraryDurableObject,
  command: TransformCommand | null,
  item?: { item_id?: string | null },
): void {
  const itemId = command?.itemId ?? item?.item_id;
  if (!itemId) {
    return;
  }
  const expected: [string, string][] = [];
  if (command) {
    // A file without artwork has no image, and an image has no variant for sizes it repeats.
    const readyArtifacts = new Set(
      listReadyArtifacts.runSync(lib.sql, { itemId }).map((row) => row.artifact_id),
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
  upsertIngestExpectations.runSync(lib.sql, {
    itemId,
    entities: JSON.stringify(expected),
  });
}

/** Loads and parses the stored transform command for `itemId`, or returns undefined if invalid. */
function itemCommand(lib: LibraryDurableObject, itemId: string): TransformCommand | undefined {
  const row = getItemCommand.runSync(lib.sql, {
    itemId,
  });
  const parsed = row ? TransformCommandSchema.safeParse(commandValue(row)) : undefined;
  return parsed?.success ? parsed.data : undefined;
}

/** Source objects looked up at a time. */
const HEADS_AT_ONCE = 20;

/** The first key after every key that starts with `prefix`, which ends with a slash. */
const afterPrefix = (prefix: string) => `${prefix.slice(0, -1)}0`;

/**
 * Reconciles object keys referenced in the database against R2, invoking `missing` for renditions
 * whose R2 object is absent and `unreferenced` for completed artifacts with no database reference.
 *
 * Since R2 lists keys lexicographically, each page is compared against the matching key range in
 * SQLite without loading either full set into memory. Renditions created after the check started
 * are excluded because their objects may not appear in earlier pages.
 */
async function compareObjects(
  lib: LibraryDurableObject,
  userId: string,
  found: {
    missing(objectKey: string): void;
    unreferenced(artifact: ReturnType<typeof listUnreferencedArtifacts.runSync>[number]): void;
  },
): Promise<void> {
  const revision = currentRevision(lib);
  const prefix = `users/${userId}/`;
  const end = afterPrefix(prefix);
  // Keys outside the prefix are never listed.
  for (const { object_key: objectKey } of listVariantsOutside.runSync(lib.sql, {
    from: prefix,
    end,
    revision,
  })) {
    found.missing(objectKey);
  }
  let after = prefix;
  let cursor: string | undefined;
  do {
    const page = await lib.env.MEDIA.list({
      prefix,
      limit: 1_000,
      ...(cursor ? { cursor } : {}),
    });
    cursor = page.truncated ? page.cursor : undefined;
    const upTo = cursor ? (page.objects.at(-1)?.key ?? after) : end;
    const stored = new Set(page.objects.map(({ key }) => key));
    for (const { object_key: objectKey } of listVariantsBetween.runSync(lib.sql, {
      after,
      upTo,
      revision,
    })) {
      if (!stored.has(objectKey)) {
        found.missing(objectKey);
      }
    }
    for (const artifact of listUnreferencedArtifacts.runSync(lib.sql, {
      after,
      upTo,
    })) {
      if (artifact.object_key !== null && stored.has(artifact.object_key)) {
        found.unreferenced(artifact);
      }
    }
    after = upTo;
  } while (cursor);
}

/** Returns the subset of `objectKeys` missing from R2. */
async function missingObjects(
  lib: LibraryDurableObject,
  objectKeys: Iterable<string>,
): Promise<Set<string>> {
  const keys = [...new Set(objectKeys)];
  const missing = new Set<string>();
  for (let start = 0; start < keys.length; start += HEADS_AT_ONCE) {
    await Promise.all(
      keys.slice(start, start + HEADS_AT_ONCE).map(async (key) => {
        if (!(await lib.env.MEDIA.head(key))) {
          missing.add(key);
        }
      }),
    );
  }
  return missing;
}

/**
 * Reconciles library entities against R2 objects and completed job expectations, optionally
 * requeuing missing outputs and queueing unreferenced artifacts for deletion when `apply` is true.
 */
export async function reconcileIngestIntegrity(
  lib: LibraryDurableObject,
  apply: boolean,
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
  // Files that finished before their expectations were recorded get them now, some at a time.
  const unrecorded = listUnrecordedSucceededItems.runSync(lib.sql, {
    limit: EXPECTATIONS_RECORDED_PER_CHECK + 1,
  });
  const jobScanTruncated = unrecorded.length > EXPECTATIONS_RECORDED_PER_CHECK;
  lib.ctx.storage.transactionSync(() => {
    for (const row of unrecorded.slice(0, EXPECTATIONS_RECORDED_PER_CHECK)) {
      const parsed = TransformCommandSchema.safeParse(commandValue(row));
      // A command that no longer parses cannot say what it made; it is not read again.
      recordIngestExpectations(lib, parsed.success ? parsed.data : null, row);
    }
  });

  // Commands are large, so retain only the fields needed to re-enqueue them.
  const itemsToRequeue = new Map<string, { jobId: string; sourceObjectKey: string }>();
  const requeue = (command: TransformCommand | undefined) => {
    if (command) {
      const { itemId, jobId, sourceObjectKey } = command;
      itemsToRequeue.set(itemId, {
        jobId,
        sourceObjectKey,
      });
    }
  };

  const itemsMissingEntities = listItemsMissingEntities.runSync(lib.sql);
  for (const { item_id: itemId } of itemsMissingEntities) {
    requeue(itemCommand(lib, itemId));
  }

  let missingVariantObjects = 0;
  let unreferencedArtifactObjects = 0;
  let queuedArtifactDeletions = 0;
  const deletionKeys: string[] = [];
  await compareObjects(lib, userId, {
    missing(objectKey) {
      missingVariantObjects += 1;
      const item = getArtifactItem.runSync(lib.sql, {
        objectKey,
      });
      requeue(item ? itemCommand(lib, item.item_id) : undefined);
    },
    unreferenced(artifact) {
      const objectKey = artifact.object_key;
      unreferencedArtifactObjects += 1;
      if (artifact.item_status === "failed" || artifact.job_status === "failed") {
        deletionKeys.push(objectKey);
        return;
      }
      const command = itemCommand(lib, artifact.item_id);
      const planned = command
        ? plannedArtifacts(command).find((plan) => plan.destinationObjectKey === objectKey)
        : undefined;
      const type = planned?.spec.kind === "audio" ? "audioVariant" : "imageVariant";
      if (
        planned &&
        isDeletedEntity.runSync(lib.sql, {
          id: planned.variantId,
          type,
        })
      ) {
        deletionKeys.push(objectKey);
        return;
      }
      requeue(command);
    },
  });

  let missingSourceObjects = 0;
  const missingSources = await missingObjects(
    lib,
    [...itemsToRequeue.values()].map(({ sourceObjectKey }) => sourceObjectKey),
  );
  for (const [itemId, { sourceObjectKey }] of itemsToRequeue) {
    if (missingSources.has(sourceObjectKey)) {
      itemsToRequeue.delete(itemId);
      missingSourceObjects += 1;
    }
  }

  let requeuedJobs = 0;
  if (apply && (itemsToRequeue.size > 0 || deletionKeys.length > 0)) {
    lib.ctx.storage.transactionSync(() => {
      for (const [itemId, { jobId }] of itemsToRequeue) {
        // Skip if another concurrent repair already requeued this item during the R2 listing.
        const requeued = requeueJobItem.runSync(lib.sql, {
          now: Date.now(),
          itemId,
        });
        if (!requeued) {
          continue;
        }
        requeuedJobs += 1;
        requeueItemArtifacts.runSync(lib.sql, {
          itemId,
        });
        recomputeJob(lib, jobId);
      }
      for (const objectKey of new Set(deletionKeys)) {
        enqueueUnreferencedArtifactDeletion.runSync(lib.sql, {
          objectKey,
          nextAttemptAt: Date.now(),
        });
        queuedArtifactDeletions += 1;
      }
    });
    if (requeuedJobs > 0) {
      await dispatchCloud(lib);
    }
    if (deletionKeys.length > 0) {
      wakeDeletionConsumer(lib);
    }
  }

  return {
    terminalJobsMissingEntities: itemsMissingEntities.length,
    missingVariantObjects,
    missingSourceObjects,
    unreferencedArtifactObjects,
    requeuedJobs,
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
  placeholder?: string | undefined;
  analysis?: AudioAnalysis | undefined;
}

/**
 * Returns `discs` with `catalog` set on `discNumber` (inserting the disc in order if absent).
 * Preserves any existing catalog on that disc and returns `discs` unchanged when `catalog` is null.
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
 * Stores all raw source file tags (including unmapped fields) in a side table so future schema
 * additions can be backfilled without re-reading R2 files. Not synced to clients.
 */
export function storeSourceFileTags(
  lib: LibraryDurableObject,
  sourceFileId: string,
  tags: readonly RawSourceTag[] | undefined,
): void {
  if (!tags?.length || !entityExists(lib, "sourceFile", sourceFileId)) {
    return;
  }
  upsertSourceFileTags.runSync(lib.sql, {
    sourceFileId,
    tags: JSON.stringify(tags),
  });
}

/** Persists transcoder-measured digests and technical media info onto the source file entity. */
export function recordSourceDigests(
  lib: LibraryDurableObject,
  command: TransformCommand,
  source: TransformResult["source"],
): void {
  const sourceFile = libraryEntity(lib, "sourceFile", command.sourceFileId);
  const sameDigests = sourceFile?.sha256 === source.sha256 && sourceFile.crc32 === source.crc32;
  const addsAudio = Boolean(source.audio);
  const addsImage = Boolean(source.image);
  if (
    !sourceFile ||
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
 * Deletes temporary artists credited on an album by earlier import files once later files
 * supersede them, unless still credited elsewhere or given user-authored metadata.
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

function imageEntity(lib: LibraryDurableObject, row: { id: string } | null | undefined) {
  return (row && libraryEntity(lib, "image", row.id)) ?? null;
}

/** Finds another image on the same owner whose original shares the same SHA-256 digest. */
function imageWithPicture(
  lib: LibraryDurableObject,
  owner: ImageOwner,
  imageId: string,
  sha256: string,
) {
  return imageEntity(
    lib,
    findImageWithPicture.runSync(lib.sql, {
      ownerId: owner.id,
      imageId,
      sha256,
    }),
  );
}

export function discardObjects(
  lib: LibraryDurableObject,
  objectKeys: readonly string[],
  reason: string,
): void {
  for (const objectKey of objectKeys) {
    enqueueDiscardedObject.runSync(lib.sql, {
      objectKey,
      reason,
      nextAttemptAt: Date.now(),
    });
  }
  if (objectKeys.length > 0) {
    wakeDeletionConsumer(lib);
  }
}

/** File extensions for known embedded picture MIME types; unknown types fall back to `.bin`. */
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

/** Formats a human-readable label for an embedded picture (e.g. `"front cover"`, `"disc"`). */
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
    placeholder?: string | undefined;
  };
};

/**
 * Adds an image and its deduplicated renditions unless the owner already has an identical picture
 * or is at its image limit. Embedded artwork never displaces an existing role holder so folder
 * images win regardless of completion order. Embedded pictures are persisted as standalone sourceFiles.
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
  // Narrow sources cap at their original dimensions across larger preset widths; retain only the
  // widest planned variant per output dimensions and discard duplicate objects.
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
  // Multiple tracks in an album often embed the same cover art; keep a single image per owner.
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
    ...(dimensions.placeholder ? { placeholder: dimensions.placeholder } : {}),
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

/** Returns total images for `owner`, including new images staged in `entities`. */
function imageCount(lib: LibraryDurableObject, owner: ImageOwner, entities: readonly unknown[]) {
  const stored =
    countOwnerImages.runSync(lib.sql, {
      ownerId: owner.id,
    })?.count ?? 0;
  const adding = entities.filter(
    (entity) =>
      (entity as { entityType?: string; createdAt?: string; revision?: number }).entityType ===
        "image" && (entity as { revision?: number }).revision === 0,
  ).length;
  return stored + adding;
}

/** Finds another image on `owner` currently holding `role`. */
function roleHolder(lib: LibraryDurableObject, owner: ImageOwner, role: string, imageId: string) {
  return imageEntity(
    lib,
    findRoleHolder.runSync(lib.sql, {
      ownerId: owner.id,
      role,
      imageId,
    })[0],
  );
}

/** Returns tracks already ingested into `albumId` from `sourceId`. */
function importedTracks(lib: LibraryDurableObject, sourceId: string, albumId: string) {
  return entitiesByKeys(
    lib,
    listImportedTracks
      .runSync(lib.sql, {
        albumId,
        sourceId,
      })
      .map(({ id }) => ({ entityType: "track" as const, entityId: id })),
  ).filter((entity): entity is Track & { entityType: "track" } => entity.entityType === "track");
}

/** Resolves primary artist credits for `artistNames` against existing library artists. */
function knownCredits(lib: LibraryDurableObject, artistNames: readonly string[]) {
  return uniqueCredits(
    [...resolveLibraryArtistNames(lib, artistNames).values()].map(({ id, creditedAs }) => ({
      artistId: id,
      ...(creditedAs ? { creditedAs } : {}),
      role: "primary",
    })),
  );
}

const creditKey = (
  credits: readonly { artistId: string; role: string; creditedAs?: string | null | undefined }[],
) =>
  JSON.stringify(
    credits.map(({ artistId, role, creditedAs }) => [artistId, role, creditedAs ?? null]),
  );

/**
 * Points `command` at the album or artist that its own was merged into while the file was
 * transcoding. The merge target counts as explicitly chosen, so the file's tags do not rename it.
 */
function followMerges(lib: LibraryDurableObject, command: TransformCommand): TransformCommand {
  const { ingestPlan, imageIngestPlan } = command;
  const albumId = ingestPlan && survivingId(lib, "album", ingestPlan.album.id);
  const owner = imageIngestPlan?.owner && survivingOwner(lib, imageIngestPlan.owner);
  return {
    ...command,
    ...(ingestPlan &&
      albumId &&
      albumId !== ingestPlan.album.id && {
        ingestPlan: {
          ...ingestPlan,
          targetAlbumId: albumId,
          album: {
            ...ingestPlan.album,
            id: albumId,
          },
        },
      }),
    ...(imageIngestPlan &&
      owner &&
      owner.id !== imageIngestPlan.owner?.id && {
        imageIngestPlan: {
          ...imageIngestPlan,
          owner,
          // As in the merge itself, the target's own artwork takes precedence.
          role:
            imageIngestPlan.role &&
            roleHolder(lib, owner, imageIngestPlan.role, imageIngestPlan.imageId)
              ? null
              : imageIngestPlan.role,
        },
      }),
  };
}

export function materializeIngest(
  lib: LibraryDurableObject,
  storedCommand: TransformCommand,
  artifacts: readonly CompletedArtifact[],
  sourceMetadata?: TransformResult["sourceMetadata"],
  source?: TransformResult["source"],
  pictures?: TransformResult["pictures"],
): void {
  const command = followMerges(lib, storedCommand);
  if (command.imageRefreshPlan) {
    refreshImage(lib, command, artifacts, new Date().toISOString(), source?.image);
    return;
  }
  if (command.inspectPlan) {
    applyInspectResult(lib, command, artifacts, source, new Date().toISOString());
    return;
  }
  if (!command.ingestPlan && !command.imageIngestPlan) {
    return;
  }
  const now = new Date().toISOString();
  const sourceFile = libraryEntity(lib, "sourceFile", command.sourceFileId);
  const sourceId = sourceFile?.sourceId ?? null;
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
        ? ({
            type: "album",
            id: command.ingestPlan.album.id,
          } as const)
        : undefined);
    if (!imageOwner && sourceId) {
      const relatedTrack = findRelatedTrackBySource.runSync(lib.sql, {
        sourceId,
      });
      if (relatedTrack) {
        imageOwner = {
          type: "album",
          id: AlbumIdSchema.parse(relatedTrack.album_id),
        };
      }
    }
    const plannedImageArtifacts = command.artifacts.filter(
      (artifact) =>
        artifact.spec.kind === "image" &&
        (!command.imageIngestPlan?.artifactIds ||
          command.imageIngestPlan.artifactIds.includes(artifact.artifactId)),
    );
    const imageArtifacts = plannedImageArtifacts
      .map((artifact) => ({
        planned: artifact,
        result: ready.get(artifact.artifactId),
      }))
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
      if (!entityExists(lib, imageOwner.type, imageOwner.id)) {
        throw new Error("Image owner was not found");
      }
    }
  }
  if (command.ingestPlan && command.embeddedPictures) {
    const audioName = sourceFile?.filename ?? "Artwork";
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
        // Embedded picture was absent or could not be rendered; discard any partial outputs.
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
      const name = `${nameFromFilename(audioName, TEXT_MAX_LENGTH - label.length - 1)} ${label}`;
      const filename = `${name}.${extension}`;
      addImage(lib, command, entities, now, {
        owner: { type: "album", id: command.ingestPlan.album.id },
        imageId: plan.imageId,
        name,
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
    // Single-file imports without a CUE sheet prefer embedded tags over filename-derived defaults.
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
  const plannedAlbumId = storedCommand.ingestPlan?.album.id;
  if (plannedAlbumId && plannedAlbumId !== ingestPlan.album.id) {
    // The file's disc number, also one from its tags, is that on the album that was merged.
    const renumber = discRenumbering(mergedDiscNumbers(lib, plannedAlbumId));
    ingestPlan = {
      ...ingestPlan,
      ...(ingestPlan.discNumber && { discNumber: renumber(ingestPlan.discNumber) }),
      tracks: ingestPlan.tracks.map((track) => ({
        ...track,
        discNumber: renumber(track.discNumber),
      })),
    };
  }
  const existingAlbum = libraryEntity(lib, "album", ingestPlan.album.id);
  if (!existingAlbum && ingestPlan.targetAlbumId) {
    throw new Error("Target album no longer exists");
  }
  // Import files complete in arbitrary order, so recompute album metadata from all ingested
  // sibling tracks. Explicitly targeted albums and CUE-named albums are not overwritten.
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
  // Resolve artist names inside the ingest transaction so concurrent/prior artists are reused
  // without creating duplicates.
  const replacePlaceholderAlbum =
    Boolean(existingAlbum) &&
    !ingestPlan.useSourceMetadata &&
    !ingestPlan.targetAlbumId &&
    ingestPlan.tracks.length > 0 &&
    Boolean(sourceId) &&
    importedTracks(lib, sourceId!, ingestPlan.album.id).length === 0;
  const resolvedArtists = resolveLibraryArtistNames(lib, [
    ...(after?.artistNames ??
      (!existingAlbum || replacePlaceholderAlbum ? ingestPlan.album.artistNames : [])),
    ...ingestPlan.tracks.flatMap((track) => [
      ...track.artistNames,
      ...track.contributors.map(({ name }) => name),
    ]),
  ]);
  const creditFor = (name: string) => {
    const resolved = resolvedArtists.get(name);
    return {
      artistId: ArtistIdSchema.parse(resolved?.id),
      ...(resolved?.creditedAs ? { creditedAs: resolved.creditedAs } : {}),
    };
  };
  const newArtists = new Map<string, string>();
  for (const [name, { id }] of resolvedArtists) {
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
    uniqueCredits(
      names.map((name) => ({
        ...creditFor(name),
        role: "primary",
      })),
    );
  if (!existingAlbum) {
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
    const album = existingAlbum;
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
      // Update only fields that still match the previous tag-derived values, preserving manual edits.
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
        ...track.artistNames.map((name) => ({
          ...creditFor(name),
          role: "primary",
        })),
        ...track.contributors.map(({ name, role, roleLabel }) => ({
          ...creditFor(name),
          role,
          ...(roleLabel ? { roleLabel } : {}),
        })),
      ]),
      sourceFileId: command.sourceFileId,
      discNumber: ingestPlan.discNumber ?? track.discNumber,
      trackNumber: track.trackNumber,
      durationMs: resolvedDurationMs,
      comment: track.comment,
      lyrics: track.lyrics ?? lyrics,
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
  if (sourceId && ingestPlan.tracks.length) {
    entities.push(
      ...importedAttachments(lib, {
        sourceId,
        albumId: ingestPlan.album.id,
        userId: command.userId,
        now,
      }),
    );
  }
  // Each audio range attaches its analysis to one output; persist analysis before inserting tracks.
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
