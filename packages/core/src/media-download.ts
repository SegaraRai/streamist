import type { PublicLibraryEntity } from "./public-library.ts";

export type MediaQuality = "original" | "encoded";

export type MediaDownloadSelection = {
  /** Track, album, artist, playlist or image IDs. Collections expand to their tracks. */
  ids: readonly string[];
  quality: MediaQuality;
  /** Also include the artwork image of each selected album or playlist. */
  includeArtwork?: boolean;
};

export type MediaDownloadItem = {
  /** `/media/...` path to pass to POST /api/media/links. */
  path: string;
  entityType: "track" | "image";
  entityId: string;
  /** Album title and track position, for sorting files into folders. */
  albumId: string | null;
  discNumber: number | null;
  trackNumber: number | null;
};

export type MediaDownloadPlan = {
  items: MediaDownloadItem[];
  /** IDs that matched nothing, or matched entities without a stored file of this quality. */
  missing: string[];
};

type Track = Extract<PublicLibraryEntity, { entityType: "track" }>;

type Image = Extract<PublicLibraryEntity, { entityType: "image" }>;

/** Relative `/media/...` path of a possibly absolute media URL. */
export function mediaPath(locator: string): string {
  return locator.startsWith("/") ? locator : new URL(locator).pathname;
}

export function trackMediaPath(track: Track, quality: MediaQuality): string | null {
  if (quality === "original") {
    const path = track.sourceFile?.downloadPath;
    return path ? mediaPath(path) : null;
  }
  const variant =
    track.variants.find((candidate) => candidate.purpose === "download") ?? track.variants[0];
  return variant ? mediaPath(variant.path) : null;
}

export function imageMediaPath(image: Image, quality: MediaQuality): string | null {
  if (quality === "original") {
    return image.downloadPath ? mediaPath(image.downloadPath) : null;
  }
  const largest = (image.preview.sources ?? []).reduce<
    (typeof image.preview.sources)[number] | undefined
  >((best, source) => (!best || source.width > best.width ? source : best), undefined);
  const path = largest?.src ?? image.preview.src;
  return path ? mediaPath(path) : null;
}

/** Resolves entity IDs to the media paths to download, deduplicating shared source files. */
export function planMediaDownloads(
  entities: readonly PublicLibraryEntity[],
  selection: MediaDownloadSelection,
): MediaDownloadPlan {
  const byId = new Map<string, PublicLibraryEntity>(entities.map((entity) => [entity.id, entity]));
  const tracks = entities.filter((entity): entity is Track => entity.entityType === "track");
  const images = entities.filter((entity): entity is Image => entity.entityType === "image");
  const items: MediaDownloadItem[] = [];
  const seen = new Set<string>();
  const missing: string[] = [];
  const addTrack = (track: Track) => {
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
  const addImage = (image: Image) => {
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
  const ordered = (list: Track[]) =>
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
