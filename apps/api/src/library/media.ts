import {
  CreateMediaArchiveRequestSchema,
  CreateMediaLinksRequestSchema,
  extensionForFormat,
  isUploadMediaType,
  PublicLibraryEntitySchema,
  UNKNOWN_MEDIA_TYPE,
  type Profile,
  type PublicLibraryEntity,
} from "@streamist/core";

import { planArchive } from "../media/archive-plan.ts";
import { mediaObjectResponse } from "../media/media-response.ts";
import { structuredLog } from "../ops/observability.ts";
import { jsonError } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { publicLibrarySnapshot } from "./public-library.ts";
import { fail, ok } from "./result.ts";
import type { LibraryCaller } from "./types.ts";

/**
 * A part of the library's JSON with the media paths a native app needs, made absolute. A path is
 * a whole string that starts with `/media/`, and JSON escapes any quote inside another string.
 */
export function nativeMediaJson(json: string, origin: string): string {
  return json.replaceAll(/(?<!\\)"\/media\//gu, `"${origin}/media/`);
}

export function nativeMediaEntities(
  entities: PublicLibraryEntity[],
  caller: LibraryCaller,
): PublicLibraryEntity[] {
  const origin = nativeMediaOrigin(caller);
  if (!origin) {
    return entities;
  }
  return entities.map((entity) =>
    PublicLibraryEntitySchema.parse(replaceMediaOrigin(entity, origin)),
  );
}

/** The HTTPS origin native media URLs are made absolute against, or null for the Web. */
export function nativeMediaOrigin(caller: LibraryCaller): string | null {
  const candidate = caller.mediaOrigin;
  if (!candidate) {
    return null;
  }
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

export function replaceMediaOrigin(value: unknown, origin: string): unknown {
  if (typeof value === "string") {
    return value.startsWith("/media/") ? `${origin}${value}` : value;
  }
  if (Array.isArray(value)) {
    return value.map((nested) => replaceMediaOrigin(nested, origin));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, replaceMediaOrigin(nested, origin)]),
    );
  }
  return value;
}

/**
 * Resolves `/media/{source|audio|image}/{id}` paths to stored objects for signed downloads.
 * Visibility follows servePublicMedia, so a managed profile cannot link to hidden media.
 */
export function resolveMediaLinks(lib: LibraryDurableObject, caller: LibraryCaller, body: unknown) {
  const parsed = CreateMediaLinksRequestSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid media link request");
  }
  const profile = requestedProfile(lib, caller);
  const entities = new Map<string, PublicLibraryEntity>(
    publicLibrarySnapshot(lib).entities.map((entity) => [entity.id, entity]),
  );
  const links = [];
  for (const path of parsed.data.paths) {
    const [, , resource = "", id = ""] = path.split("/");
    if (profile.kind === "managed" && !profileCanAccessMedia(lib, profile, resource, id)) {
      return fail(404, `Not found: ${path}`);
    }
    const row = storedMediaObject(lib, entities, resource, id);
    if (!row) {
      return fail(404, `Not found: ${path}`);
    }
    links.push({
      path,
      objectKey: row.object_key,
      filename: row.filename,
      // Uploads before media types were checked kept whatever type the client declared.
      mediaType:
        resource !== "source" || isUploadMediaType(row.media_type)
          ? row.media_type
          : UNKNOWN_MEDIA_TYPE,
      byteSize: row.byte_size,
    });
  }
  return ok({ links });
}

/** The stored object behind `/media/{resource}/{id}`, named as a download of it is. */
function storedMediaObject(
  lib: LibraryDurableObject,
  entities: ReadonlyMap<string, PublicLibraryEntity>,
  resource: string,
  id: string,
) {
  if (resource === "source") {
    return [
      ...lib.sql.exec<{
        object_key: string;
        media_type: string;
        byte_size: number;
        crc32: number | null;
        created_at: string;
        filename: string;
      }>(
        `SELECT blob.object_key, blob.media_type, blob.byte_size, blob.crc32, blob.created_at,
                media.filename
              FROM source_files AS media
              JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
              JOIN entities AS entity
                ON entity.entity_type = 'sourceFile' AND entity.entity_id = media.source_file_id
            WHERE media.source_file_id = ? AND entity.deleted = 0`,
        id,
      ),
    ][0];
  }
  if (resource === "audio") {
    return [
      ...lib.sql.exec<{
        object_key: string;
        media_type: string;
        byte_size: number;
        crc32: number | null;
        created_at: string;
        owner_id: string;
        format: string;
      }>(
        `SELECT blob.object_key, blob.media_type, blob.byte_size, blob.crc32, blob.created_at,
                media.track_id AS owner_id, media.format
            FROM audio_variants AS media
            JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
            JOIN entities AS entity
              ON entity.entity_type = 'audioVariant' AND entity.entity_id = media.variant_id
          WHERE media.variant_id = ? AND entity.deleted = 0`,
        id,
      ),
    ].map((value) => {
      const track = entities.get(value.owner_id);
      const title = track?.entityType === "track" ? track.title : value.owner_id;
      return {
        ...value,
        filename: `${title}.${extensionForFormat(value.format)}`,
      };
    })[0];
  }
  return [
    ...lib.sql.exec<{
      object_key: string;
      media_type: string;
      byte_size: number;
      crc32: number | null;
      created_at: string;
      owner_id: string;
      format: string;
      width: number;
    }>(
      `SELECT blob.object_key, blob.media_type, blob.byte_size, blob.crc32, blob.created_at,
              media.image_id AS owner_id, media.format, media.width
          FROM image_variants AS media
          JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
          JOIN entities AS entity
            ON entity.entity_type = 'imageVariant' AND entity.entity_id = media.variant_id
        WHERE media.variant_id = ? AND entity.deleted = 0`,
      id,
    ),
  ].map((value) => {
    const image = entities.get(value.owner_id);
    const name =
      image?.entityType === "image" ? image.name.replace(/\.[^.]*$/u, "") : value.owner_id;
    return {
      ...value,
      filename: `${name}-${String(value.width)}.${extensionForFormat(value.format)}`,
    };
  })[0];
}

/**
 * Lays out a ZIP archive of tracks and collections the caller can see. The Worker streams it;
 * this only names its files and finds their objects.
 */
export function resolveMediaArchive(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  body: unknown,
) {
  const parsed = CreateMediaArchiveRequestSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid media archive request");
  }
  const entities = new Map<string, PublicLibraryEntity>(
    publicLibrarySnapshot(lib).entities.map((entity) => [entity.id, entity]),
  );
  const plan = planArchive(
    projectedLibrary(lib, requestedProfile(lib, caller)),
    parsed.data.ids,
    parsed.data.quality,
    (path) => {
      const [, , resource = "", id = ""] = path.split("/");
      const row = storedMediaObject(lib, entities, resource, id);
      return row
        ? {
            objectKey: row.object_key,
            size: row.byte_size,
            crc32: row.crc32,
            filename: row.filename,
            modifiedAt: new Date(row.created_at),
          }
        : null;
    },
  );
  if (!plan.files.length) {
    return fail(404, "There are no files to export");
  }
  return ok(plan);
}

export function profileCanAccessMedia(
  lib: LibraryDurableObject,
  profile: Profile,
  resource: string,
  mediaId: string,
): boolean {
  const projected = projectedLibrary(lib, profile);
  const visibleTrackIds = new Set<string>(
    projected.filter((entity) => entity.entityType === "track").map(({ id }) => id),
  );
  const visibleImageIds = new Set<string>(
    projected.filter((entity) => entity.entityType === "image").map(({ id }) => id),
  );
  const audioTrack = (variantId: string) =>
    [
      ...lib.sql.exec<{ track_id: string }>(
        "SELECT track_id FROM audio_variants WHERE variant_id = ? LIMIT 1",
        variantId,
      ),
    ][0]?.track_id;
  const imageOwner = (variantId: string) =>
    [
      ...lib.sql.exec<{ image_id: string }>(
        "SELECT image_id FROM image_variants WHERE variant_id = ? LIMIT 1",
        variantId,
      ),
    ][0]?.image_id;
  if (resource === "audio") {
    const trackId = audioTrack(mediaId);
    return Boolean(trackId && visibleTrackIds.has(trackId));
  }
  if (resource === "image") {
    const imageId = imageOwner(mediaId);
    return Boolean(imageId && visibleImageIds.has(imageId));
  }
  if (resource === "source") {
    const tracks = lib.sql.exec<{ id: string }>(
      `SELECT entity_id AS id FROM entities
        WHERE entity_type = 'track' AND deleted = 0
          AND json_extract(payload, '$.sourceFileId') = ?`,
      mediaId,
    );
    if ([...tracks].some(({ id }) => visibleTrackIds.has(id))) {
      return true;
    }
    // A CUE sheet opens with any visible track cut from the audio file it describes.
    const cueTracks = lib.sql.exec<{ id: string }>(
      `SELECT entity.entity_id AS id
         FROM source_files AS audio
         JOIN entities AS entity
           ON entity.entity_type = 'track' AND entity.deleted = 0
          AND json_extract(entity.payload, '$.sourceFileId') = audio.source_file_id
        WHERE audio.cue_sheet_file_id = ?`,
      mediaId,
    );
    if ([...cueTracks].some(({ id }) => visibleTrackIds.has(id))) {
      return true;
    }
    // Artwork embedded in an audio file names that file as its source; seeing the artwork
    // does not open the audio, which only its tracks do.
    const images = lib.sql.exec<{ id: string }>(
      `SELECT image.image_id AS id
         FROM images AS image
         JOIN source_files AS source ON source.source_file_id = image.source_file_id
        WHERE image.source_file_id = ? AND source.kind = 'image'`,
      mediaId,
    );
    return [...images].some(({ id }) => visibleImageIds.has(id));
  }
  const trackId = audioTrack(mediaId);
  if (trackId) {
    return visibleTrackIds.has(trackId);
  }
  const imageId = imageOwner(mediaId);
  return Boolean(imageId && visibleImageIds.has(imageId));
}

export async function serveMediaObject(
  lib: LibraryDurableObject,
  range: string | null,
  objectKey: string,
  mediaType: string,
  cacheable: boolean,
  attachment?: {
    filename: string;
  },
): Promise<Response> {
  const object = await lib.env.MEDIA.get(
    objectKey,
    range ? { range: new Headers({ range }) } : undefined,
  );
  if (!object) {
    console.warn(structuredLog("warn", "media.r2_object_missing", { objectKey }));
    return jsonError("Not found", 404);
  }
  return mediaObjectResponse(range, object, mediaType, cacheable, attachment);
}
