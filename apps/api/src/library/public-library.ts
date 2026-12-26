import {
  PublicLibraryEntitySchema,
  TrackDetailsSchema,
  type Entity,
  type PublicArtwork,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import {
  selectLibraryPart,
  type LibraryIndex,
  type LibraryPart,
  type LibrarySelection,
  type LibraryView,
  type LibraryViewOptions,
} from "@streamist/core/library-part";
import { lyricsKind, type TrackTexts } from "@streamist/core/library-sql";
import {
  UNKNOWN_MEDIA_TYPE,
  isUploadMediaType,
  mediaTypeForAudioVariant,
} from "@streamist/core/media";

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
import getPublicAudio from "./queries/public/get-public-audio.sql";
import getPublicImage from "./queries/public/get-public-image.sql";
import getPublicSource from "./queries/public/get-public-source.sql";
import listAlbumAttachments from "./queries/public/list-album-attachments.sql";
import listPublicAudioVariants from "./queries/public/list-public-audio-variants.sql";
import listPublicEntities from "./queries/public/list-public-entities.sql";
import listPublicImageSizes from "./queries/public/list-public-image-sizes.sql";
import listPublicIndex from "./queries/public/list-public-index.sql";
import listPublicSourceFiles from "./queries/public/list-public-source-files.sql";
import listSelectedAudioVariants from "./queries/public/list-selected-audio-variants.sql";
import listSelectedEntities from "./queries/public/list-selected-entities.sql";
import listSelectedImageSizes from "./queries/public/list-selected-image-sizes.sql";
import listSelectedSourceFiles from "./queries/public/list-selected-source-files.sql";
import listTrackTexts from "./queries/public/list-track-texts.sql";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";
import type {
  AudioVariantRow,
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
  for (const row of only === null
    ? listPublicAudioVariants.runSync(lib.sql)
    : listSelectedAudioVariants.runSync(lib.sql, {
        idsJson: only,
      })) {
    const variants = byTrack.get(row.track_id) ?? [];
    variants.push({
      purpose: row.purpose as AudioVariantRow["purpose"],
      format: row.format,
      mediaType: mediaTypeForAudioVariant(row.format, row.object_key, row.media_type),
      byteSize: row.byte_size,
      durationMs: row.duration_ms,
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
  for (const row of only === null
    ? listPublicSourceFiles.runSync(lib.sql)
    : listSelectedSourceFiles.runSync(lib.sql, {
        idsJson: only,
      })) {
    const stored = row.media_info_json
      ? (JSON.parse(row.media_info_json) as {
          audio?: NonNullable<PublicTrack["sourceFile"]>["audio"];
          image?: NonNullable<PublicTrack["sourceFile"]>["image"];
        })
      : null;
    byId.set(row.source_file_id, {
      filename: row.filename,
      kind: row.kind as SourceFileRow["kind"],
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
  for (const row of only === null
    ? listPublicImageSizes.runSync(lib.sql)
    : listSelectedImageSizes.runSync(lib.sql, {
        idsJson: only,
      })) {
    const size: ImageSize = {
      id: row.variant_id,
      purpose: row.purpose as ImageVariantRow["purpose"],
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

type Only = string | null;

/** What decides which entities a view shows, read without building any of them. */
export function libraryIndex(lib: LibraryDurableObject): LibraryIndex {
  const entities = {
    album: [],
    artist: [],
    playlist: [],
    tag: [],
    track: [],
  } as Record<string, unknown[]>;
  for (const row of listPublicIndex.runSync(lib.sql)) {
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
    tags: entities.tag,
  } as unknown as LibraryIndex;
}

/** Keeps what the index needs of an entity, so that its texts can be let go. */
function indexed(payload: string) {
  const value = JSON.parse(payload) as Record<string, unknown>;
  return {
    id: value.id,
    name: value.name,
    sortName: value.sortName,
    aliases: value.aliases,
    title: value.title,
    sortTitle: value.sortTitle,
    createdAt: value.createdAt,
    releaseDate: value.releaseDate,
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
  options: LibraryViewOptions,
  index: LibraryIndex,
): { entities: PublicLibraryEntity[]; part: LibraryPart } {
  const { part, selection } = selectLibraryPart(index, view, options);
  return {
    entities: selection.ids.size > 0 ? publicLibraryEntities(lib, selection) : [],
    part,
  };
}

/** The library as clients read it, or only the entities of `selection`. */
export function publicLibraryEntities(
  lib: LibraryDurableObject,
  selection?: LibrarySelection,
): PublicLibraryEntity[] {
  const only = selection ? JSON.stringify([...selection.ids]) : null;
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
    if (entity.entityType === "attachment") {
      const { userId: _userId, sourceFileId, ...value } = entity;
      return [
        PublicLibraryEntitySchema.parse({
          ...value,
          sourceFile: sourceFiles.get(sourceFileId) ?? null,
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
    if (selection.imageOwnerId) {
      // The owner may be an artist or a playlist, which have none.
      for (const row of listAlbumAttachments.runSync(lib.sql, {
        albumId: selection.imageOwnerId,
      })) {
        entities.push(...publicEntities(projectEntity(lib, row)));
      }
    }
  }
  for (const row of only === null
    ? listPublicEntities.runSync(lib.sql)
    : listSelectedEntities.runSync(lib.sql, {
        idsJson: only,
      })) {
    const entity =
      row.entity_type === "image" ? images.get(row.entity_id) : projectEntity(lib, row);
    if (entity) {
      entities.push(...publicEntities(entity));
    }
  }
  return entities;
}

/** Serves `/media/{source|audio|image}/{id}` as the caller's profile may see it. */
export async function servePublicMedia(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  path: string,
  range: string | null,
): Promise<Response> {
  const [, , resource, id] = path.split("/");
  if (!id || (resource !== "source" && resource !== "audio" && resource !== "image")) {
    return jsonError("Not found", 404);
  }
  const profile = requestedProfile(lib, caller);
  if (profile.kind === "managed" && !profileCanAccessMedia(lib, profile, resource, id)) {
    return jsonError("Not found", 404);
  }
  const row = {
    audio: () => getPublicAudio.runSync(lib.sql, { id }),
    image: () => getPublicImage.runSync(lib.sql, { id }),
    source: () => getPublicSource.runSync(lib.sql, { id }),
  }[resource]();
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
        filename: typeof row.filename === "string" ? row.filename : id,
      },
    );
  }
  return serveMediaObject(lib, range, row.object_key, row.media_type, true);
}

/**
 * What the query tables tell of the texts that the snapshot leaves out. The caller asks only for
 * tracks that its view of the library showed it.
 */
export function readTrackTexts(
  lib: LibraryDurableObject,
  trackIds: readonly string[],
): Record<string, TrackTexts> {
  return Object.fromEntries(
    listTrackTexts
      .runSync(lib.sql, {
        idsJson: JSON.stringify(trackIds),
      })
      .map((row) => [
        row.entity_id,
        {
          lyricsKind: lyricsKind(row.lyrics as string | null),
          hasComment: row.has_comment,
          sourceTags: row.source_tags,
        },
      ]),
  );
}

/** Reads the text of a track that the snapshot leaves out. */
export function readTrackDetails(lib: LibraryDurableObject, trackId: string) {
  const track = libraryEntity(lib, "track", trackId);
  if (track?.entityType !== "track") {
    return fail(404, "Track not found");
  }
  return ok(TrackDetailsSchema.parse(track));
}
