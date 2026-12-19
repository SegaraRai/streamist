import {
  PublicLibraryEntitySchema,
  TrackDetailsSchema,
  UNKNOWN_MEDIA_TYPE,
  isUploadMediaType,
  mediaTypeForAudioVariant,
  selectLibraryPart,
  type Entity,
  type LibraryIndex,
  type LibraryPart,
  type LibrarySelection,
  type LibraryView,
  type PublicArtwork,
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
import { libraryEntity, projectEntity, storedImages } from "./entities.ts";
import { profileCanAccessMedia, serveMediaObject } from "./media.ts";
import { requestedProfile } from "./profiles.ts";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";
import type {
  AudioVariantRow,
  EntityRow,
  ImageVariantRow,
  LibraryCaller,
  PublicSnapshotCache,
  SourceFileRow,
} from "./types.ts";

type PublicImage = Extract<Entity, { entityType: "image" }>;

/**
 * The library as clients read it, kept until the next revision. A Durable Object has 128 MB, and
 * the files and variants of a large library are most of its entities, so the stored entities are
 * never all in memory: `libraryEntity` and SQL read those a request needs.
 */
export function publicLibrarySnapshot(lib: LibraryDurableObject): PublicSnapshotCache {
  const revision = currentRevision(lib);
  if (lib.publicSnapshotCache?.revision === revision) {
    return lib.publicSnapshotCache;
  }
  // Let go of the old library before the new one is built.
  lib.publicSnapshotCache = null;
  lib.publicSnapshotCache = {
    revision,
    entities: publicLibraryEntities(lib),
  };
  return lib.publicSnapshotCache;
}

const isoTime = (milliseconds: number) => new Date(milliseconds).toISOString();

// These read the entities after the rows they describe (CROSS JOIN keeps that order), so that
// a selection looks up only its own rows; SQLite would otherwise read every variant entity.

/** What clients learn of each track's encoded files. */
function publicAudioVariants(lib: LibraryDurableObject, only: Only) {
  const byTrack = new Map<string, PublicTrack["variants"]>();
  for (const row of lib.sql.exec<AudioVariantRow & { updated_at: number; payload: string | null }>(
    `SELECT variant.variant_id, variant.track_id, variant.purpose, variant.format,
            variant.duration_ms, variant.blob_object_key AS object_key, blob.media_type,
            blob.byte_size, variant.created_at, entity.updated_at, entity.payload
       FROM audio_variants AS variant
       CROSS JOIN entities AS entity
         ON entity.entity_type = 'audioVariant' AND entity.entity_id = variant.variant_id
       JOIN media_blobs AS blob ON blob.object_key = variant.blob_object_key
      WHERE entity.deleted = 0 ${only.where("variant.track_id")}
      ORDER BY variant.track_id, variant.purpose, variant.variant_id`,
    ...only.bindings,
  )) {
    const stored = row.payload
      ? (JSON.parse(row.payload) as { bitrateKbps?: number | null })
      : null;
    const variants = byTrack.get(row.track_id) ?? [];
    variants.push({
      purpose: row.purpose,
      format: row.format,
      mediaType: mediaTypeForAudioVariant(row.format, row.object_key, row.media_type),
      byteSize: row.byte_size,
      durationMs: row.duration_ms,
      ...(stored?.bitrateKbps ? { bitrateKbps: stored.bitrateKbps } : {}),
      createdAt: row.created_at,
      updatedAt: isoTime(row.updated_at),
      path: `/media/audio/${row.variant_id}`,
    });
    byTrack.set(row.track_id, variants);
  }
  return byTrack;
}

type PublicTrack = Extract<PublicLibraryEntity, { entityType: "track" }>;

/** What clients learn of the files that tracks and images come from. */
function publicSourceFiles(lib: LibraryDurableObject, only: Only) {
  const byId = new Map<string, NonNullable<PublicTrack["sourceFile"]>>();
  for (const row of lib.sql.exec<
    SourceFileRow & {
      updated_at: number;
      payload: string | null;
      cue_id: string | null;
      cue_filename: string | null;
      cue_object_key: string | null;
      cue_byte_size: number;
    }
  >(
    `SELECT source.source_file_id, source.kind, source.filename,
            source.blob_object_key AS object_key,
            COALESCE(blob.media_type, 'application/octet-stream') AS media_type,
            COALESCE(blob.byte_size, 0) AS byte_size, source.media_info_json, source.created_at,
            entity.updated_at, entity.payload,
            cue.source_file_id AS cue_id, cue.filename AS cue_filename,
            cue.blob_object_key AS cue_object_key, COALESCE(cue_blob.byte_size, 0) AS cue_byte_size
       FROM source_files AS source
       CROSS JOIN entities AS entity
         ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
       LEFT JOIN media_blobs AS blob ON blob.object_key = source.blob_object_key
       LEFT JOIN source_files AS cue ON cue.source_file_id = source.cue_sheet_file_id
       LEFT JOIN media_blobs AS cue_blob ON cue_blob.object_key = cue.blob_object_key
      WHERE entity.deleted = 0 ${only.where(
        `source.source_file_id`,
        `SELECT json_extract(payload, '$.sourceFileId') FROM entities
          WHERE entity_type = 'track' AND entity_id IN (SELECT value FROM json_each(?1))
         UNION ALL
         SELECT source_file_id FROM images WHERE owner_id IN (SELECT value FROM json_each(?1))`,
      )}`,
    ...only.bindings,
  )) {
    const stored = row.media_info_json
      ? (JSON.parse(row.media_info_json) as {
          audio?: NonNullable<PublicTrack["sourceFile"]>["audio"];
          image?: NonNullable<PublicTrack["sourceFile"]>["image"];
        })
      : null;
    byId.set(row.source_file_id, {
      filename: row.filename,
      kind: row.kind,
      mediaType: row.media_type,
      byteSize: row.byte_size,
      downloadPath: row.object_key ? `/media/source/${row.source_file_id}` : null,
      ...(stored?.audio ? { audio: stored.audio } : {}),
      ...(stored?.image ? { image: stored.image } : {}),
      ...(row.cue_id && row.cue_filename
        ? {
            cueSheet: {
              filename: row.cue_filename,
              byteSize: row.cue_byte_size,
              downloadPath: row.cue_object_key ? `/media/source/${row.cue_id}` : null,
            },
          }
        : {}),
      createdAt: row.created_at,
      updatedAt: isoTime(row.updated_at),
    });
  }
  return byId;
}

interface ImageSize {
  id: string;
  purpose: "thumbnail" | "artwork";
  width: number;
  height: number;
}

/** The renditions of each image, smallest first. */
function imageSizes(lib: LibraryDurableObject, only: Only) {
  const byImage = new Map<string, ImageSize[]>();
  for (const row of lib.sql.exec<ImageVariantRow>(
    `SELECT variant.variant_id, variant.image_id, variant.purpose, variant.width, variant.height
       FROM image_variants AS variant
       CROSS JOIN entities AS entity
         ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
      WHERE entity.deleted = 0 ${only.where(
        "variant.image_id",
        "SELECT image_id FROM images WHERE owner_id IN (SELECT value FROM json_each(?1))",
      )}
      ORDER BY variant.image_id, variant.width, entity.revision, variant.variant_id`,
    ...only.bindings,
  )) {
    const size: ImageSize = {
      id: row.variant_id,
      purpose: row.purpose,
      width: row.width,
      height: row.height,
    };
    const sizes = byImage.get(row.image_id) ?? [];
    const previous = sizes.at(-1);
    // Images ingested before duplicate sizes were dropped may hold several variants of one
    // width; a source set lists each width once, preferring the artwork variant.
    if (previous?.width !== size.width) {
      sizes.push(size);
    } else if (previous.purpose !== "artwork" && size.purpose === "artwork") {
      sizes[sizes.length - 1] = size;
    }
    byImage.set(row.image_id, sizes);
  }
  return byImage;
}

/** Limits a query to the entities of a selection, whose IDs it binds as JSON; or to nothing. */
interface Only {
  where(column: string, ids?: string): string;
  bindings: string[];
}

const EVERYTHING: Only = { where: () => "", bindings: [] };

const onlyOf = ({ ids }: LibrarySelection): Only => ({
  where: (column, selected = "SELECT value FROM json_each(?1)") => `AND ${column} IN (${selected})`,
  bindings: [JSON.stringify([...ids])],
});

/** What decides which entities a view shows, read without building any of them. */
function libraryIndex(lib: LibraryDurableObject): LibraryIndex {
  const entities = { album: [], artist: [], playlist: [], track: [] } as Record<string, unknown[]>;
  for (const row of lib.sql.exec<EntityRow>(
    `SELECT entity_type, entity_id, payload, revision, updated_at
       FROM entities
      WHERE deleted = 0 AND entity_type IN ('album', 'artist', 'playlist', 'track')`,
  )) {
    entities[row.entity_type]!.push(
      // The order of a playlist is kept apart from it.
      row.entity_type === "playlist" ? projectEntity(lib, row) : indexed(row.payload!),
    );
  }
  return {
    albums: entities.album,
    artists: entities.artist,
    playlists: entities.playlist,
    tracks: entities.track,
  } as unknown as LibraryIndex;
}

/** Keeps what the index needs of an entity, so that its texts can be let go. */
function indexed(payload: string) {
  const value = JSON.parse(payload) as Record<string, unknown>;
  return {
    id: value.id,
    name: value.name,
    sortName: value.sortName,
    title: value.title,
    createdAt: value.createdAt,
    albumId: value.albumId,
    discNumber: value.discNumber,
    trackNumber: value.trackNumber,
    credits: value.credits ?? [],
    tagIds: value.tagIds ?? [],
  };
}

/**
 * What one view of the owner's library shows. It is read from the database, not taken from the
 * whole library, which takes far longer to build when the object has just started.
 */
export function publicLibraryPart(
  lib: LibraryDurableObject,
  view: LibraryView,
): { entities: PublicLibraryEntity[]; part: LibraryPart } {
  const { part, selection } = selectLibraryPart(libraryIndex(lib), view);
  return {
    entities: selection.ids.size > 0 ? publicLibraryEntities(lib, selection) : [],
    part,
  };
}

/** What one view shows of a library that a profile has already been applied to. */
export function partOfLibrary(
  entities: readonly PublicLibraryEntity[],
  view: LibraryView,
): { entities: PublicLibraryEntity[]; part: LibraryPart } {
  const { part, selection } = selectLibraryPart(
    {
      albums: entities.filter((entity) => entity.entityType === "album"),
      artists: entities.filter((entity) => entity.entityType === "artist"),
      playlists: entities.filter((entity) => entity.entityType === "playlist"),
      tracks: entities.filter((entity) => entity.entityType === "track"),
    },
    view,
  );
  return {
    entities: entities.filter((entity) =>
      entity.entityType === "image"
        ? entity.owner.id === selection.imageOwnerId
        : selection.ids.has(entity.id),
    ),
    part,
  };
}

/** The library as clients read it, or only the entities of `selection`. */
function publicLibraryEntities(
  lib: LibraryDurableObject,
  selection?: LibrarySelection,
): PublicLibraryEntity[] {
  const only = selection ? onlyOf(selection) : EVERYTHING;
  const variantsByTrack = publicAudioVariants(lib, only);
  const sourceFiles = publicSourceFiles(lib, only);
  // Album analysis is derived lazily. Every write that marks an album also bumps the
  // revision, so a snapshot cached for a revision never holds a stale album.
  refreshAlbumAnalyses(lib);
  const trackAnalyses = trackAnalysisSummaries(lib, selection?.ids);
  const albumAnalyses = albumAnalysisSummaries(lib);
  const trackAnalysis = (trackId: string) => {
    const analysis = trackAnalyses.get(trackId);
    if (!analysis) {
      throw new Error(`Missing track analysis: ${trackId}`);
    }
    return analysis;
  };
  const sizesByImage = imageSizes(lib, only);
  const images = storedImages(lib, selection && { ownerIds: [...selection.ids] });
  const imagesByOwnerRole = new Map<string, PublicImage>();
  for (const image of images.values()) {
    if (image.role) {
      imagesByOwnerRole.set(`${image.owner.type}:${image.owner.id}:${image.role}`, image);
    }
  }
  const imageArtwork = (image: PublicImage): PublicArtwork | null => {
    const candidates = sizesByImage.get(image.id) ?? [];
    if (candidates.length === 0) {
      return null;
    }
    return {
      id: image.id,
      sources: candidates.map((variant) => ({
        src: `/media/image/${variant.id}`,
        width: variant.width,
        height: variant.height,
      })),
      width: image.width,
      height: image.height,
      palette: image.palette,
      ...(image.placeholder ? { placeholder: image.placeholder } : {}),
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
  const publicEntities = (entity: Entity): PublicLibraryEntity[] => {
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
          sourceFile: source ?? null,
          analysis: trackAnalysis(entity.id),
          variants: variantsByTrack.get(entity.id) ?? [],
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
          downloadPath: source?.kind === "image" ? source.downloadPath : null,
          ...(source?.image ? { sourceInfo: source.image } : {}),
          sourceFile: source?.kind === "image" ? source : null,
        }),
      ];
    }
    return [];
  };
  const entities: PublicLibraryEntity[] = [];
  if (selection) {
    for (const image of images.values()) {
      if (image.owner.id === selection.imageOwnerId) {
        entities.push(...publicEntities(image));
      }
    }
  }
  for (const row of lib.sql.exec<EntityRow>(
    `SELECT entity_type, entity_id, payload, revision, updated_at
       FROM entities
      WHERE deleted = 0
        AND entity_type IN ('album', 'artist', 'image', 'playlist', 'tag', 'track')
        ${only.where("entity_id")}
      ORDER BY revision, entity_id`,
    ...only.bindings,
  )) {
    const entity =
      row.entity_type === "image" ? images.get(row.entity_id) : projectEntity(lib, row);
    if (entity) {
      entities.push(...publicEntities(entity));
    }
  }
  return entities;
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
  const track = libraryEntity(lib, "track", trackId);
  if (track?.entityType !== "track") {
    return fail(404, "Track not found");
  }
  return ok(TrackDetailsSchema.parse(track));
}
