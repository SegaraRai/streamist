import {
  extensionForFormat,
  CreateMediaLinksRequestSchema,
  PublicLibraryEntitySchema,
  type Entity,
  type Profile,
  type PublicLibraryEntity,
} from "@streamist/core";

import { mediaObjectResponse } from "../media/media-response.ts";
import { structuredLog } from "../ops/observability.ts";
import { jsonError } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { projectedLibrary, requestedProfile } from "./profiles.ts";
import { storedEntities } from "./snapshot.ts";

export function nativeMediaResponse(
  lib: LibraryDurableObject,
  body: string,
  request: Request,
): string {
  const origin = nativeMediaOrigin(lib, request);
  if (!origin) {
    return body;
  }
  const parsed: unknown = JSON.parse(body);
  return JSON.stringify(replaceMediaOrigin(parsed, origin));
}

export function nativeMediaEntities(
  lib: LibraryDurableObject,
  entities: PublicLibraryEntity[],
  request: Request,
): PublicLibraryEntity[] {
  const origin = nativeMediaOrigin(lib, request);
  if (!origin) {
    return entities;
  }
  return entities.map((entity) =>
    PublicLibraryEntitySchema.parse(replaceMediaOrigin(entity, origin)),
  );
}

export function nativeMediaOrigin(lib: LibraryDurableObject, request: Request): string | null {
  if (request.headers.get("sec-streamist-native") !== "1") {
    return null;
  }
  const candidate = request.headers.get("x-streamist-media-origin");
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
export async function resolveMediaLinks(
  lib: LibraryDurableObject,
  request: Request,
  url: URL,
): Promise<Response> {
  const userId = url.searchParams.get("userId");
  const parsed = CreateMediaLinksRequestSchema.safeParse(await request.json().catch(() => null));
  if (!userId || !parsed.success) {
    return jsonError("Invalid media link request", 400);
  }
  const profile = requestedProfile(
    lib,
    request,
    request.headers.get("x-streamist-owner-name") ?? undefined,
  );
  const entities = new Map<string, Entity>(
    storedEntities(lib).map((entity) => [entity.id, entity]),
  );
  const links = [];
  for (const path of parsed.data.paths) {
    const [, , resource = "", id = ""] = path.split("/");
    if (profile.kind === "managed" && !profileCanAccessMedia(lib, profile, resource, id)) {
      return jsonError(`Not found: ${path}`, 404);
    }
    const row =
      resource === "source"
        ? [
            ...lib.sql.exec<{
              object_key: string;
              media_type: string;
              byte_size: number;
              filename: string;
            }>(
              `SELECT blob.object_key, blob.media_type, blob.byte_size, media.filename
                 FROM source_files AS media
                 JOIN media_blobs AS blob ON blob.object_key = media.blob_object_key
                 JOIN entities AS entity
                   ON entity.entity_type = 'sourceFile' AND entity.entity_id = media.source_file_id
                WHERE media.source_file_id = ? AND entity.deleted = 0`,
              id,
            ),
          ][0]
        : resource === "audio"
          ? [
              ...lib.sql.exec<{
                object_key: string;
                media_type: string;
                byte_size: number;
                owner_id: string;
                format: string;
              }>(
                `SELECT blob.object_key, blob.media_type, blob.byte_size,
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
            })[0]
          : [
              ...lib.sql.exec<{
                object_key: string;
                media_type: string;
                byte_size: number;
                owner_id: string;
                format: string;
                width: number;
              }>(
                `SELECT blob.object_key, blob.media_type, blob.byte_size,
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
                image?.entityType === "image"
                  ? image.name.replace(/\.[^.]*$/u, "")
                  : value.owner_id;
              return {
                ...value,
                filename: `${name}-${String(value.width)}.${extensionForFormat(value.format)}`,
              };
            })[0];
    if (!row) {
      return jsonError(`Not found: ${path}`, 404);
    }
    links.push({
      path,
      objectKey: row.object_key,
      filename: row.filename,
      mediaType: row.media_type,
      byteSize: row.byte_size,
    });
  }
  return Response.json({ ok: true, data: { links } });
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
    return storedEntities(lib).some(
      (entity) =>
        (entity.entityType === "track" &&
          entity.sourceFileId === mediaId &&
          visibleTrackIds.has(entity.id)) ||
        (entity.entityType === "image" &&
          entity.sourceFileId === mediaId &&
          visibleImageIds.has(entity.id)),
    );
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
  request: Request,
  objectKey: string,
  mediaType: string,
  cacheable: boolean,
): Promise<Response> {
  const object = await lib.env.MEDIA.get(
    objectKey,
    request.headers.has("range") ? { range: request.headers } : undefined,
  );
  if (!object) {
    console.warn(structuredLog("warn", "media.r2_object_missing", { objectKey }));
    return jsonError("Not found", 404);
  }
  return mediaObjectResponse(request, object, mediaType, cacheable);
}
