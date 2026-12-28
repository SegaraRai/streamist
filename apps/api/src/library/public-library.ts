import { TrackFileTagsSchema } from "@streamist/core/ingest";
import {
  PublicLibraryEntitySchema,
  TrackDetailsSchema,
  type Entity,
  type PublicArtwork,
  type PublicLibraryEntity,
  type PublicTrack,
} from "@streamist/core/library";
import {
  selectLibraryPart,
  type LibraryIndex,
  type LibraryPart,
  type LibrarySelection,
  type LibraryView,
  type LibraryViewOptions,
} from "@streamist/core/library-part";
import { lyricsKind, type LibrarySqlExtras } from "@streamist/core/library-sql";
import {
  UNKNOWN_MEDIA_TYPE,
  isUploadMediaType,
  mediaTypeForAudioVariant,
  type AudioSignal,
  type SourceFileKind,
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
import {
  entityValues,
  libraryEntity,
  refsOfIds,
  refsOfTypes,
  storedImages,
  type EntityRef,
  type EntityType,
  type TypedEntity,
} from "./entities.ts";
import { profileCanAccessMedia, serveMediaObject } from "./media.ts";
import { requestedProfile } from "./profiles.ts";
import listShownOwners from "./queries/changes/list-shown-owners.sql";
import getPublicAudio from "./queries/public/get-public-audio.sql";
import getPublicImage from "./queries/public/get-public-image.sql";
import getPublicSource from "./queries/public/get-public-source.sql";
import getTrackFileTags from "./queries/public/get-track-file-tags.sql";
import listAlbumAttachments from "./queries/public/list-album-attachments.sql";
import listFileDigests from "./queries/public/list-file-digests.sql";
import listPublicAudioVariants from "./queries/public/list-public-audio-variants.sql";
import listPublicImageSizes from "./queries/public/list-public-image-sizes.sql";
import listPublicSourceFiles from "./queries/public/list-public-source-files.sql";
import listSelectedAudioVariants from "./queries/public/list-selected-audio-variants.sql";
import listSelectedImageSizes from "./queries/public/list-selected-image-sizes.sql";
import listSelectedSourceFiles from "./queries/public/list-selected-source-files.sql";
import listTrackExtras from "./queries/public/list-track-extras.sql";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";
import type { LibraryCaller, PublicSnapshotCache } from "./types.ts";

/** Entity types exposed to clients. */
const PUBLIC_TYPES = [
  "album",
  "artist",
  "attachment",
  "image",
  "playlist",
  "tag",
  "track",
] as const satisfies readonly EntityType[];

type PublicImage = Extract<Entity, { entityType: "image" }>;

/**
 * Returns the cached public library snapshot for the current revision. To stay within the 128 MB
 * Durable Object memory limit, internal entities (source files and variants) are queried on demand
 * via SQL rather than held in memory.
 */
export function publicLibrarySnapshot(lib: LibraryDurableObject): PublicSnapshotCache {
  const revision = currentRevision(lib);
  if (lib.publicSnapshotCache?.revision === revision) {
    return lib.publicSnapshotCache;
  }
  // Release the previous snapshot before allocating the new one.
  lib.publicSnapshotCache = null;
  lib.publicSnapshotCache = {
    revision,
    entities: publicLibraryEntities(lib),
  };
  return lib.publicSnapshotCache;
}

const isoTime = (milliseconds: number) => new Date(milliseconds).toISOString();

/** Loads public audio variant metadata grouped by track ID. */
function publicAudioVariants(lib: LibraryDurableObject, only: Only) {
  const byTrack = new Map<string, PublicTrack["variants"]>();
  for (const row of only === null
    ? listPublicAudioVariants.runSync(lib.sql)
    : listSelectedAudioVariants.runSync(lib.sql, {
        idsJson: only,
      })) {
    const variants = byTrack.get(row.track_id) ?? [];
    variants.push({
      purpose: row.purpose as TypedEntity<"audioVariant">["purpose"],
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

/** Loads public source file metadata (including attached CUE sheets) keyed by sourceFile ID. */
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
      kind: row.kind as SourceFileKind,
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
      purpose: row.purpose as TypedEntity<"imageVariant">["purpose"],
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

/** Loads lightweight index rows for view selection without materializing full public entities. */
export function libraryIndex(lib: LibraryDurableObject): LibraryIndex {
  // Ordered by creation ID (UUIDv7) to break ties deterministically between identically sorted tracks.
  const read = (type: EntityType) =>
    storedValues(
      lib,
      refsOfTypes(lib, [type]).toSorted((left, right) => (left.id < right.id ? -1 : 1)),
    );
  return {
    albums: read("album"),
    artists: read("artist"),
    playlists: read("playlist"),
    tracks: read("track"),
    tags: read("tag"),
  } as unknown as LibraryIndex;
}

/**
 * Loads raw entity rows without track text fields (`comment`, `lyrics`, `sourceTags`).
 * Validated downstream by the public entity schemas.
 */
const storedValues = (lib: LibraryDurableObject, refs: readonly EntityRef[]) =>
  entityValues(lib, refs, { withTexts: false }) as unknown as Entity[];

/**
 * Loads a partial library slice for a single SSR view directly from SQL, avoiding the cold-start
 * cost of building the full library snapshot.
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

/** Builds the public entities with these IDs, of any type; IDs that name none are left out. */
export function publicEntitiesByIds(
  lib: LibraryDurableObject,
  ids: readonly string[],
): PublicLibraryEntity[] {
  // Files and renditions are looked up by the owner of an image and the album of an attachment.
  const owners = listShownOwners.runSync(lib.sql, {
    idsJson: JSON.stringify(ids),
  });
  const wanted = new Set<string>(ids);
  return publicLibraryEntities(lib, {
    ids: new Set([...ids, ...owners.flatMap(({ id }) => (id === null ? [] : [id]))]),
    imageOwnerId: null,
    images: wanted,
  }).filter(({ id }) => wanted.has(id));
}

/** Builds public library entities for the full library, or for `selection` when provided. */
export function publicLibraryEntities(
  lib: LibraryDurableObject,
  selection?: LibrarySelection & {
    /** Images to include, besides all those of `imageOwnerId`. */
    images?: ReadonlySet<string>;
  },
): PublicLibraryEntity[] {
  const only = selection ? JSON.stringify([...selection.ids]) : null;
  const variantsByTrack = publicAudioVariants(lib, only);
  const sourceFiles = publicSourceFiles(lib, only);
  // Album analysis is derived lazily. Every write that marks an album also bumps the
  // revision, so a snapshot cached for a revision never holds a stale album.
  refreshAlbumAnalyses(lib);
  const trackAnalyses = trackAnalysisSummaries(lib, selection?.ids);
  const albumAnalyses = albumAnalysisSummaries(lib, selection?.ids);
  const trackAnalysis = (trackId: string) => {
    const analysis = trackAnalyses.get(trackId);
    if (!analysis) {
      throw new Error(`Missing track analysis: ${trackId}`);
    }
    return analysis;
  };
  const sizesByImage = imageSizes(lib, only);
  const images = storedImages(lib, selection && [...selection.ids]);
  const imagesByOwnerRole = new Map<string, PublicImage>();
  for (const image of images) {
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
  if (selection) {
    return [
      ...images.filter(
        ({ id, owner }) => owner.id === selection.imageOwnerId || selection.images?.has(id),
      ),
      ...storedValues(lib, [
        // The owner may be an artist or a playlist, which have no attachments.
        ...(selection.imageOwnerId
          ? listAlbumAttachments.runSync(lib.sql, { albumId: selection.imageOwnerId })
          : []),
        ...refsOfIds(lib, selection.ids).filter(
          ({ type }) => type !== "image" && (PUBLIC_TYPES as readonly string[]).includes(type),
        ),
      ]),
    ].flatMap(publicEntities);
  }
  const refs = refsOfTypes(lib, PUBLIC_TYPES);
  const stored = new Map<string, Entity>(
    [
      ...images,
      ...storedValues(
        lib,
        refs.filter(({ type }) => type !== "image"),
      ),
    ].map((entity) => [entity.id, entity]),
  );
  return refs.flatMap(({ id }) => publicEntities(stored.get(id)!));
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
      {
        filename: typeof row.filename === "string" ? row.filename : id,
      },
    );
  }
  return serveMediaObject(lib, range, row.object_key, row.media_type);
}

/**
 * Reads what the SQL tables show of tracks, images and attachments beyond their public entities.
 */
export function readSqlExtras(
  lib: LibraryDurableObject,
  ids: readonly string[],
): Record<string, LibrarySqlExtras> {
  const idsJson = JSON.stringify(ids);
  return Object.fromEntries([
    ...listTrackExtras.runSync(lib.sql, { idsJson }).map((row) => [
      row.id,
      {
        sha256: row.sha256,
        crc32: row.crc32,
        track: {
          lyricsKind: lyricsKind(row.lyrics),
          hasComment: row.has_comment,
          sourceTags: row.source_tags,
          signal: row.signal_json === null ? null : (JSON.parse(row.signal_json) as AudioSignal),
        },
      },
    ]),
    ...listFileDigests
      .runSync(lib.sql, { idsJson })
      .map(({ id, sha256, crc32 }) => [id, { sha256, crc32 }]),
  ]) as Record<string, LibrarySqlExtras>;
}

/** Reads full track detail fields (`comment`, `lyrics`) omitted from the library snapshot. */
export function readTrackDetails(lib: LibraryDurableObject, trackId: string) {
  const track = libraryEntity(lib, "track", trackId);
  if (track?.entityType !== "track") {
    return fail(404, "Track not found");
  }
  return ok(TrackDetailsSchema.parse(track));
}

/** Reads every tag of a track's file as it was written, including those Streamist has no field for. */
export function readTrackFileTags(lib: LibraryDurableObject, trackId: string) {
  const row = getTrackFileTags.runSync(lib.sql, { trackId });
  if (!row) {
    return fail(404, "Track not found");
  }
  return ok(
    TrackFileTagsSchema.parse({
      trackId,
      tags: row.tags === null ? [] : JSON.parse(row.tags),
    }),
  );
}
