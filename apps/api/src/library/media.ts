import {
  CreateMediaArchiveRequestSchema,
  CreateMediaLinksRequestSchema,
} from "@streamist/core/api";
import { PublicLibraryEntitySchema, type PublicLibraryEntity } from "@streamist/core/library";
import { extensionForFormat, isUploadMediaType, UNKNOWN_MEDIA_TYPE } from "@streamist/core/media";

import { planArchive } from "../media/archive-plan.ts";
import { mediaObjectResponse } from "../media/media-response.ts";
import { structuredLog } from "../ops/observability.ts";
import { jsonError } from "../utils.ts";
import { entitiesWithContents } from "./contents.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import getArchiveAudio from "./queries/media/get-archive-audio.sql";
import getArchiveImage from "./queries/media/get-archive-image.sql";
import getArchiveSource from "./queries/media/get-archive-source.sql";
import getImageName from "./queries/media/get-image-name.sql";
import getSourceAttachment from "./queries/media/get-source-attachment.sql";
import getTrackTitle from "./queries/media/get-track-title.sql";
import getVariantImage from "./queries/media/get-variant-image.sql";
import getVariantTrack from "./queries/media/get-variant-track.sql";
import listCueTracks from "./queries/media/list-cue-tracks.sql";
import listSourceImages from "./queries/media/list-source-images.sql";
import listSourceTracks from "./queries/media/list-source-tracks.sql";
import { fail, ok } from "./result.ts";
import { LibraryScope, type ScopedType } from "./scope.ts";
import type { LibraryCaller } from "./types.ts";

/**
 * Rewrites relative `"/media/..."` JSON string values to absolute URLs for native apps.
 * Relies on JSON escaping quotes inside string literals so `"/media/` only matches string starts.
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
  const scope = new LibraryScope(lib, caller);
  const links = [];
  for (const path of parsed.data.paths) {
    const [, , resource = "", id = ""] = path.split("/");
    if (resource !== "source" && resource !== "audio" && resource !== "image") {
      return fail(404, `Not found: ${path}`);
    }
    if (!canAccessMedia(scope, resource, id)) {
      return fail(404, `Not found: ${path}`);
    }
    const row = storedMediaObject(lib, resource, id);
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

function nameOf(lib: LibraryDurableObject, table: "images" | "tracks", id: string): string {
  const query = table === "images" ? getImageName : getTrackTitle;
  return query.runSync(lib.sql, { id })!.name;
}

/** Resolves `/media/{resource}/{id}` to its R2 object metadata and download filename. */
function storedMediaObject(lib: LibraryDurableObject, resource: string, id: string) {
  if (resource === "source") {
    return getArchiveSource.runSync(lib.sql, { id });
  }
  if (resource === "audio") {
    const value = getArchiveAudio.runSync(lib.sql, { id });
    if (!value) {
      return null;
    }
    const title = nameOf(lib, "tracks", value.owner_id);
    return {
      ...value,
      filename: `${title}.${extensionForFormat(value.format)}`,
    };
  }
  const value = getArchiveImage.runSync(lib.sql, { id });
  if (!value) {
    return null;
  }
  const name = nameOf(lib, "images", value.owner_id).replace(/\.[^.]*$/u, "");
  return {
    ...value,
    filename: `${name}-${String(value.width)}.${extensionForFormat(value.format)}`,
  };
}

/**
 * Plans a ZIP archive of tracks and collections visible to the caller's profile.
 * Returns file paths and R2 object metadata; the Worker streams the ZIP bytes.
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
  const plan = planArchive(
    entitiesWithContents(new LibraryScope(lib, caller), parsed.data.ids),
    parsed.data.ids,
    parsed.data.quality,
    (path) => {
      const [, , resource = "", id = ""] = path.split("/");
      const row = storedMediaObject(lib, resource, id);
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

/** Returns whether this file belongs to an entity visible to the profile. */
export function canAccessMedia(
  scope: LibraryScope,
  resource: "source" | "audio" | "image",
  mediaId: string,
): boolean {
  if (scope.isOwner) {
    return true;
  }
  const { sql } = scope.lib;
  const seesAny = (type: ScopedType, ids: readonly { id: string }[]) =>
    scope.visible(
      type,
      ids.map(({ id }) => id),
    ).size > 0;
  switch (resource) {
    case "audio": {
      const trackId = getVariantTrack.runSync(sql, {
        id: mediaId,
      })?.track_id;
      return Boolean(trackId && scope.has("track", trackId));
    }
    case "image": {
      const imageId = getVariantImage.runSync(sql, {
        id: mediaId,
      })?.image_id;
      return Boolean(imageId && scope.has("image", imageId));
    }
    default: {
      const attachment = getSourceAttachment.runSync(sql, {
        sourceFileId: mediaId,
      });
      // A CUE sheet is seen with any track cut from its audio file. Embedded artwork references its
      // parent audio file, but seeing the artwork alone must not give access to the audio.
      return (
        seesAny(
          "track",
          listSourceTracks.runSync(sql, {
            sourceFileId: mediaId,
          }),
        ) ||
        seesAny(
          "track",
          listCueTracks.runSync(sql, {
            sourceFileId: mediaId,
          }),
        ) ||
        (attachment !== null && scope.has("attachment", attachment.id)) ||
        seesAny(
          "image",
          listSourceImages.runSync(sql, {
            sourceFileId: mediaId,
          }),
        )
      );
    }
  }
}

export async function serveMediaObject(
  lib: LibraryDurableObject,
  range: string | null,
  objectKey: string,
  mediaType: string,
  attachment?: {
    filename: string;
  },
): Promise<Response> {
  const object = await lib.env.MEDIA.get(
    objectKey,
    range ? { range: new Headers({ range }) } : undefined,
  );
  if (!object) {
    console.warn(
      structuredLog("warn", "media.r2_object_missing", {
        objectKey,
      }),
    );
    return jsonError("Not found", 404);
  }
  return mediaObjectResponse(range, object, mediaType, attachment);
}
