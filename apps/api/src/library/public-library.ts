import {
  PublicLibraryEntitySchema,
  TrackDetailsSchema,
  UNKNOWN_MEDIA_TYPE,
  isUploadMediaType,
  type Entity,
  type PublicLibraryEntity,
} from "@streamist/core";

import { structuredLog } from "../ops/observability.ts";
import { jsonError } from "../utils.ts";
import {
  EMPTY_ALBUM_ANALYSIS,
  albumAnalysisSummaries,
  refreshAlbumAnalyses,
  trackAnalysisSummaries,
} from "./analysis.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { profileCanAccessMedia, serveMediaObject } from "./media.ts";
import { requestedProfile } from "./profiles.ts";
import { fail, ok } from "./result.ts";
import { snapshotEntities } from "./snapshot.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller, PublicSnapshotCache } from "./types.ts";

/** The library as clients read it, and as it is stored, kept until the next revision. */
export function publicLibrarySnapshot(lib: LibraryDurableObject): PublicSnapshotCache {
  const revision = currentRevision(lib);
  if (lib.publicSnapshotCache?.revision === revision) {
    return lib.publicSnapshotCache;
  }
  const stored = snapshotEntities(lib);
  lib.publicSnapshotCache = {
    revision,
    stored,
    entities: publicLibraryEntities(lib, stored),
  };
  return lib.publicSnapshotCache;
}

function publicLibraryEntities(
  lib: LibraryDurableObject,
  entities: readonly Entity[],
): PublicLibraryEntity[] {
  const variantsByTrack = Map.groupBy(
    entities
      .filter((entity) => entity.entityType === "audioVariant")
      .toSorted((a, b) => a.purpose.localeCompare(b.purpose) || a.id.localeCompare(b.id)),
    (variant) => variant.trackId,
  );
  const sourceFiles = new Map(
    entities
      .filter((entity) => entity.entityType === "sourceFile")
      .map((sourceFile) => [sourceFile.id, sourceFile]),
  );
  // Album analysis is derived lazily. Every write that marks an album also bumps the
  // revision, so a snapshot cached for a revision never holds a stale album.
  refreshAlbumAnalyses(lib);
  const trackAnalyses = trackAnalysisSummaries(lib);
  const albumAnalyses = albumAnalysisSummaries(lib);
  const trackAnalysis = (trackId: string) => {
    const analysis = trackAnalyses.get(trackId);
    if (!analysis) {
      throw new Error(`Missing track analysis: ${trackId}`);
    }
    return analysis;
  };
  const images = new Map<string, Extract<Entity, { entityType: "image" }>>(
    entities.filter((entity) => entity.entityType === "image").map((image) => [image.id, image]),
  );
  const variantsByImage = new Map<string, Array<Extract<Entity, { entityType: "imageVariant" }>>>();
  for (const variant of entities.filter((entity) => entity.entityType === "imageVariant")) {
    const candidates = variantsByImage.get(variant.imageId) ?? [];
    candidates.push(variant);
    variantsByImage.set(variant.imageId, candidates);
  }
  for (const [imageId, candidates] of variantsByImage) {
    // Images ingested before duplicate sizes were dropped may hold several variants of one
    // width; a source set lists each width once, preferring the artwork variant.
    const byWidth = new Map<number, (typeof candidates)[number]>();
    for (const variant of candidates) {
      const kept = byWidth.get(variant.width);
      if (!kept || (kept.purpose !== "artwork" && variant.purpose === "artwork")) {
        byWidth.set(variant.width, variant);
      }
    }
    variantsByImage.set(
      imageId,
      [...byWidth.values()].toSorted((left, right) => left.width - right.width),
    );
  }
  const imagesByOwnerRole = new Map<string, Extract<Entity, { entityType: "image" }>>();
  for (const image of images.values()) {
    if (image.role) {
      imagesByOwnerRole.set(`${image.owner.type}:${image.owner.id}:${image.role}`, image);
    }
  }
  const imageArtwork = (image: Extract<Entity, { entityType: "image" }>) => {
    const candidates = variantsByImage.get(image.id) ?? [];
    const preferred =
      candidates.find((variant) => variant.purpose === "artwork") ?? candidates.at(-1);
    if (!preferred) {
      return null;
    }
    return {
      src: `/media/image/${preferred.id}`,
      sources: candidates.map((variant) => ({
        src: `/media/image/${variant.id}`,
        width: variant.width,
      })),
      width: preferred.width,
      height: preferred.height,
      palette: image.palette,
    };
  };
  const artwork = (
    owner: {
      type: "album" | "artist" | "playlist";
      id: string;
    },
    role: "artwork" | "heroBackground" = "artwork",
  ) => {
    const image = imagesByOwnerRole.get(`${owner.type}:${owner.id}:${role}`);
    if (!image) {
      return null;
    }
    return imageArtwork(image);
  };
  return entities.flatMap((entity) => {
    if (entity.entityType === "artist") {
      const { userId: _userId, ...value } = entity;
      return [
        PublicLibraryEntitySchema.parse({
          ...value,
          artwork: artwork({
            type: "artist",
            id: entity.id,
          }),
          heroBackground: artwork(
            {
              type: "artist",
              id: entity.id,
            },
            "heroBackground",
          ),
        }),
      ];
    }
    if (entity.entityType === "album" || entity.entityType === "playlist") {
      const { userId: _userId, ...value } = entity;
      return [
        PublicLibraryEntitySchema.parse({
          ...value,
          artwork: artwork({
            type: entity.entityType,
            id: entity.id,
          }),
          ...(entity.entityType === "album"
            ? { analysis: albumAnalyses.get(entity.id) ?? EMPTY_ALBUM_ANALYSIS }
            : {}),
        }),
      ];
    }
    if (entity.entityType === "track") {
      const {
        userId: _userId,
        sourceFileId,
        comment: _comment,
        lyrics: _lyrics,
        sourceTags: _sourceTags,
        ...value
      } = entity;
      const source = sourceFiles.get(sourceFileId);
      return [
        PublicLibraryEntitySchema.parse({
          ...value,
          sourceFile: source
            ? {
                filename: source.filename,
                kind: source.kind,
                mediaType: source.mediaType,
                byteSize: source.byteSize,
                downloadPath: source.objectKey ? `/media/source/${source.id}` : null,
                createdAt: source.createdAt,
                updatedAt: source.updatedAt,
              }
            : null,
          analysis: trackAnalysis(entity.id),
          variants: (variantsByTrack.get(entity.id) ?? []).map((variant) => ({
            purpose: variant.purpose,
            format: variant.format,
            mediaType: variant.mediaType,
            byteSize: variant.byteSize,
            durationMs: variant.durationMs,
            createdAt: variant.createdAt,
            updatedAt: variant.updatedAt,
            path: `/media/audio/${variant.id}`,
          })),
        }),
      ];
    }
    if (entity.entityType === "tag") {
      const { userId: _userId, ...value } = entity;
      return [PublicLibraryEntitySchema.parse(value)];
    }
    if (entity.entityType === "image") {
      const preview = imageArtwork(entity);
      if (!preview) {
        return [];
      }
      const { userId: _userId, sourceFileId, ...value } = entity;
      const source = sourceFiles.get(sourceFileId);
      return [
        PublicLibraryEntitySchema.parse({
          ...value,
          preview,
          // Embedded artwork has no original of its own: its source is the audio file.
          downloadPath:
            source?.objectKey && source.kind === "image" ? `/media/source/${source.id}` : null,
        }),
      ];
    }
    return [];
  });
}

/** Serves `/media/{source|audio|image|variant}/{id}` as the caller's profile may see it. */
export async function servePublicMedia(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  path: string,
  range: string | null,
): Promise<Response> {
  const [, , resource, id] = path.split("/");
  if (
    !id ||
    (resource !== "source" &&
      resource !== "audio" &&
      resource !== "image" &&
      resource !== "variant")
  ) {
    return jsonError("Not found", 404);
  }
  const profile = requestedProfile(lib, caller);
  if (profile.kind === "managed" && !profileCanAccessMedia(lib, profile, resource, id)) {
    return jsonError("Not found", 404);
  }
  if (resource === "variant") {
    const legacyRow = [
      ...lib.sql.exec<{ object_key: string; media_type: string }>(
        `SELECT blob.object_key, blob.media_type
           FROM audio_variants AS variant
           JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
           JOIN entities AS entity
             ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
          WHERE variant.variant_id = ? AND entity.deleted = 0
          UNION ALL
         SELECT blob.object_key, blob.media_type
           FROM image_variants AS variant
           JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
           JOIN entities AS entity
             ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
          WHERE variant.variant_id = ? AND entity.deleted = 0
          LIMIT 1`,
        id,
        id,
      ),
    ][0];
    if (!legacyRow) {
      return jsonError("Not found", 404);
    }
    return serveMediaObject(lib, range, legacyRow.object_key, legacyRow.media_type, true);
  }
  const table =
    resource === "source"
      ? { name: "source_files", id: "source_file_id", entityType: "sourceFile" }
      : resource === "audio"
        ? { name: "audio_variants", id: "variant_id", entityType: "audioVariant" }
        : { name: "image_variants", id: "variant_id", entityType: "imageVariant" };
  const row = [
    ...lib.sql.exec<{ object_key: string; media_type: string; filename: string | null }>(
      `SELECT blob.object_key, blob.media_type,
              ${resource === "source" ? "media.filename" : "NULL"} AS filename
         FROM ${table.name} AS media
         JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
         JOIN entities AS entity
           ON entity.entity_type = '${table.entityType}' AND entity.entity_id = media.${table.id}
        WHERE media.${table.id} = ? AND entity.deleted = 0`,
      id,
    ),
  ][0];
  if (!row) {
    console.warn(
      structuredLog("warn", "media.entity_missing", {
        resource,
        entityId: id,
        revision: currentRevision(lib),
      }),
    );
    return jsonError("Not found", 404);
  }
  if (resource === "source") {
    // Uploads before media types were checked kept whatever type the client declared.
    return serveMediaObject(
      lib,
      range,
      row.object_key,
      isUploadMediaType(row.media_type) ? row.media_type : UNKNOWN_MEDIA_TYPE,
      false,
      {
        filename: row.filename ?? id,
      },
    );
  }
  return serveMediaObject(lib, range, row.object_key, row.media_type, true);
}

/** Reads the text of a track that the snapshot leaves out. */
export function readTrackDetails(lib: LibraryDurableObject, trackId: string) {
  const track = publicLibrarySnapshot(lib).stored.find(
    (entity) => entity.entityType === "track" && entity.id === trackId,
  );
  if (track?.entityType !== "track") {
    return fail(404, "Track not found");
  }
  return ok(TrackDetailsSchema.parse(track));
}
