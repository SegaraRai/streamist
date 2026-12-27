import type { ArtworkSource, Collection, Track } from "@streamist/client";
import { artworkSourcesUpTo, pickAudioVariant } from "@streamist/core/library";

import {
  DEFAULT_DEVICE_SETTINGS,
  type OfflineAudioQuality,
  type OfflineImageMaxWidth,
} from "#lib/settings/device-settings.ts";

import type { OfflineTrack } from "./offline-store.ts";

export interface OfflineTrackOptions {
  audioQuality?: OfflineAudioQuality;
  imageMaxWidth?: OfflineImageMaxWidth;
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
  return [...new Set(artworkSourcesUpTo(artwork.sources, maxWidth).map(({ src }) => src))].filter(
    Boolean,
  );
}

/** Picks the audio variant to save offline for a track at the chosen quality. */
export function offlineAudioVariant(
  track: Track,
  quality: OfflineAudioQuality,
): { url: string; bytes: number } | undefined {
  const matched = pickAudioVariant(track.variants ?? [], quality);
  return matched
    ? {
        url: matched.audioUrl,
        bytes: matched.byteSize,
      }
    : undefined;
}

/** Returns a lookup function mapping track IDs to their offline audio and artwork files. */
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
  const audioQuality = options.audioQuality ?? DEFAULT_DEVICE_SETTINGS.offlineAudioQuality;
  const imageMaxWidth = options.imageMaxWidth ?? DEFAULT_DEVICE_SETTINGS.offlineImageMaxWidth;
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
