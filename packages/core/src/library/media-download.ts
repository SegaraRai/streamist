import {
  largestArtworkSource,
  type PublicAttachment,
  type PublicImage,
  type PublicLibraryEntity,
  type PublicTrack,
} from "./public-library.ts";

export type MediaQuality = "original" | "encoded";

type MediaDownloadSelection = {
  /** Track, album, artist, playlist, image or attachment IDs. Collections expand to their tracks. */
  ids: readonly string[];
  quality: MediaQuality;
  /** Also include the artwork image of each selected album or playlist. */
  includeArtwork?: boolean;
  /** Also include the attachments of each selected album, which have only an original. */
  includeAttachments?: boolean;
};

export type MediaDownloadItem = {
  /** `/media/...` path to pass to POST /api/media/links. */
  path: string;
  entityType: "track" | "image" | "attachment";
  entityId: string;
  /** Album title and track position, for sorting files into folders. */
  albumId: string | null;
  discNumber: number | null;
  trackNumber: number | null;
};

type MediaDownloadPlan = {
  items: MediaDownloadItem[];
  /** IDs that matched nothing, or matched entities without a stored file of this quality. */
  missing: string[];
};

/** Relative `/media/...` path of a possibly absolute media URL. */
export function mediaPath(locator: string): string {
  return locator.startsWith("/") ? locator : new URL(locator).pathname;
}

export function trackMediaPath(track: PublicTrack, quality: MediaQuality): string | null {
  if (quality === "original") {
    const path = track.sourceFile?.downloadPath;
    return path ? mediaPath(path) : null;
  }
  const variant =
    track.variants.find((candidate) => candidate.purpose === "download") ?? track.variants[0];
  return variant ? mediaPath(variant.path) : null;
}

export function imageMediaPath(image: PublicImage, quality: MediaQuality): string | null {
  if (quality === "original") {
    return image.downloadPath ? mediaPath(image.downloadPath) : null;
  }
  const largest = largestArtworkSource(image.preview.sources);
  return largest ? mediaPath(largest.src) : null;
}

/** Returns the original download path for an attachment (attachments have no transcoded variants). */
export function attachmentMediaPath(attachment: PublicAttachment): string | null {
  const path = attachment.sourceFile?.downloadPath;
  return path ? mediaPath(path) : null;
}

/** Returns all attachments for `albumId`, sorted naturally by filename. */
export function albumAttachments(
  entities: readonly PublicLibraryEntity[],
  albumId: string,
): PublicAttachment[] {
  return entities
    .filter(
      (entity): entity is PublicAttachment =>
        entity.entityType === "attachment" && entity.albumId === albumId,
    )
    .toSorted((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
}

/** Resolves entity IDs to the media paths to download, deduplicating shared source files. */
export function planMediaDownloads(
  entities: readonly PublicLibraryEntity[],
  selection: MediaDownloadSelection,
): MediaDownloadPlan {
  const byId = new Map<string, PublicLibraryEntity>(entities.map((entity) => [entity.id, entity]));
  const tracks = entities.filter((entity): entity is PublicTrack => entity.entityType === "track");
  const images = entities.filter((entity): entity is PublicImage => entity.entityType === "image");
  const items: MediaDownloadItem[] = [];
  const seen = new Set<string>();
  const missing: string[] = [];
  const addTrack = (track: PublicTrack) => {
    const path = trackMediaPath(track, selection.quality);
    if (!path) {
      return false;
    }
    if (!seen.has(path)) {
      seen.add(path);
      items.push({
        path,
        entityType: "track",
        entityId: track.id,
        albumId: track.albumId,
        discNumber: track.discNumber,
        trackNumber: track.trackNumber,
      });
    }
    return true;
  };
  const addImage = (image: PublicImage) => {
    const path = imageMediaPath(image, selection.quality);
    if (!path) {
      return false;
    }
    if (!seen.has(path)) {
      seen.add(path);
      items.push({
        path,
        entityType: "image",
        entityId: image.id,
        albumId: image.owner.type === "album" ? image.owner.id : null,
        discNumber: null,
        trackNumber: null,
      });
    }
    return true;
  };
  const addAttachment = (attachment: PublicAttachment) => {
    const path = attachmentMediaPath(attachment);
    if (!path) {
      return false;
    }
    if (!seen.has(path)) {
      seen.add(path);
      items.push({
        path,
        entityType: "attachment",
        entityId: attachment.id,
        albumId: attachment.albumId,
        discNumber: null,
        trackNumber: null,
      });
    }
    return true;
  };
  const ordered = (list: PublicTrack[]) =>
    list.toSorted(
      (left, right) =>
        left.discNumber - right.discNumber ||
        left.trackNumber - right.trackNumber ||
        left.title.localeCompare(right.title),
    );
  for (const id of selection.ids) {
    const entity = byId.get(id);
    let found = false;
    if (entity?.entityType === "track") {
      found = addTrack(entity);
    } else if (entity?.entityType === "image") {
      found = addImage(entity);
    } else if (entity?.entityType === "attachment") {
      found = addAttachment(entity);
    } else if (
      entity?.entityType === "album" ||
      entity?.entityType === "artist" ||
      entity?.entityType === "playlist"
    ) {
      const members =
        entity.entityType === "album"
          ? ordered(tracks.filter((track) => track.albumId === id))
          : entity.entityType === "artist"
            ? ordered(
                tracks.filter((track) => track.credits.some((credit) => credit.artistId === id)),
              )
            : entity.entries.flatMap(({ trackId }) => {
                const track = byId.get(trackId);
                return track?.entityType === "track" ? [track] : [];
              });
      for (const track of members) {
        found = addTrack(track) || found;
      }
      if (selection.includeArtwork && entity.entityType !== "artist") {
        const artwork = images.find(
          (image) =>
            image.role === "artwork" &&
            image.owner.type === entity.entityType &&
            image.owner.id === id,
        );
        if (artwork) {
          addImage(artwork);
        }
      }
      if (selection.includeAttachments && entity.entityType === "album") {
        for (const attachment of albumAttachments(entities, id)) {
          found = addAttachment(attachment) || found;
        }
      }
    }
    if (!found) {
      missing.push(id);
    }
  }
  return {
    items,
    missing,
  };
}
