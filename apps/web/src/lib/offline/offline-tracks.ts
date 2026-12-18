import { isStreamingMediaType } from "@streamist/core";

import type { OfflineAudioQuality, OfflineImageMaxWidth } from "#lib/settings/device-settings.ts";
import type { ArtworkSource, Collection, Track } from "#lib/types.ts";

import type { OfflineTrack } from "./offline-store";

export interface OfflineTrackOptions {
  audioQuality?: OfflineAudioQuality;
  imageMaxWidth?: OfflineImageMaxWidth;
}

interface SizedSource {
  url: string;
  width: number;
}

/** Parses an HTML `srcset` string into `{ url, width }` entries, smallest width first. */
export function parseArtworkSrcset(srcset: string | undefined): SizedSource[] {
  if (!srcset) {
    return [];
  }
  const entries: SizedSource[] = [];
  for (const part of srcset.split(",")) {
    const tokens = part.trim().split(/\s+/u);
    const url = tokens[0];
    const widthToken = tokens[1];
    if (!url || !widthToken?.endsWith("w")) {
      continue;
    }
    const width = Number(widthToken.slice(0, -1));
    if (Number.isFinite(width) && width > 0) {
      entries.push({ url, width });
    }
  }
  return entries.toSorted((left, right) => left.width - right.width);
}

/**
 * Formats a `srcset` capped to `maxWidth` so an offline browser never picks an uncached large size.
 * Falls back to the smallest available entry when every variant exceeds `maxWidth`.
 */
export function cappedArtworkSrcset(
  srcset: string | undefined,
  maxWidth: number,
): string | undefined {
  const entries = parseArtworkSrcset(srcset);
  if (entries.length === 0) {
    return srcset;
  }
  const within = entries.filter(({ width }) => width <= maxWidth);
  const kept = within.length > 0 ? within : [entries[0]];
  return kept.map(({ url, width }) => `${url} ${String(width)}w`).join(", ");
}

/**
 * Sizes of an image kept offline: every rendition up to `maxWidth` (so rows use small thumbnails
 * and large views stay crisp without caching 2560/4096 px variants). Falls back to the smallest
 * available rendition if every variant is wider than `maxWidth`.
 */
export function artworkFiles(artwork: ArtworkSource | undefined, maxWidth: number): string[] {
  if (!artwork) {
    return [];
  }
  const entries = parseArtworkSrcset(artwork.srcset);
  if (entries.length === 0) {
    return artwork.src ? [artwork.src] : [];
  }
  const within = entries.filter(({ width }) => width <= maxWidth);
  const kept = within.length > 0 ? within : [entries[0]];
  const urls = kept.map(({ url }) => url);
  if (artwork.src && (!artwork.width || artwork.width <= maxWidth)) {
    urls.push(artwork.src);
  }
  return [...new Set(urls)].filter(Boolean);
}

/** Picks the audio variant to save offline for a track at the chosen quality. */
export function offlineAudioVariant(
  track: Track,
  quality: OfflineAudioQuality = "low",
): { url: string; bytes: number } | undefined {
  const variants = (track.variants ?? []).filter(
    (variant) => !variant.mediaType || isStreamingMediaType(variant.mediaType),
  );
  const purpose = quality === "high" ? "download" : "stream";
  const matched =
    variants.find(
      (variant) =>
        variant.purpose === purpose &&
        variant.format?.toLowerCase() === "opus" &&
        variant.mediaType?.startsWith("audio/webm"),
    ) ?? variants.find((variant) => variant.purpose === purpose);
  if (matched) {
    return { url: matched.audioUrl, bytes: matched.byteSize ?? 0 };
  }
  if (!track.audioUrl) {
    return undefined;
  }
  return {
    url: track.audioUrl,
    bytes: track.variants?.find((variant) => variant.audioUrl === track.audioUrl)?.byteSize ?? 0,
  };
}

/** Finds tracks of a library with the files that saving them offline stores. */
export function offlineTracks(
  {
    tracks,
    collections,
  }: {
    tracks: readonly Track[];
    collections: readonly Collection[];
  },
  options: OfflineTrackOptions = {},
): (id: string) => OfflineTrack | undefined {
  const audioQuality = options.audioQuality ?? "low";
  const imageMaxWidth = options.imageMaxWidth ?? 960;
  const library = new Map(tracks.map((track) => [track.id, track]));
  const imagesOfTrack = new Map<string, Set<string>>();
  for (const { artwork, trackIds } of collections) {
    const files = artworkFiles(artwork, imageMaxWidth);
    for (const id of files.length > 0 ? trackIds : []) {
      const images = imagesOfTrack.get(id) ?? new Set();
      for (const file of files) {
        images.add(file);
      }
      imagesOfTrack.set(id, images);
    }
  }
  return (id) => {
    const track = library.get(id);
    if (!track) {
      return undefined;
    }
    const audio = offlineAudioVariant(track, audioQuality);
    if (!audio) {
      return undefined;
    }
    return {
      id,
      url: audio.url,
      bytes: audio.bytes,
      images: [...(imagesOfTrack.get(id) ?? [])].toSorted(),
    };
  };
}
