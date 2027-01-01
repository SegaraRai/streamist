import type { Track } from "@streamist/client/library";
import type { PlaybackMedia } from "@streamist/client/playback-backend";
import { pickArtworkSource, pickAudioVariant } from "@streamist/core/library";
import { isStreamingMediaType } from "@streamist/core/media";

import type { PlaybackQuality } from "./settings.ts";

export interface PlaybackMediaOptions {
  /** Local offline file URL for the track; takes precedence over all streams. */
  offlineUrl?: string | undefined;
  /** Pre-converted artwork (e.g. a JPEG data URL for Windows SMTC). */
  artworkOverride?: string | undefined;
  /** Explicitly selected variant ID; takes precedence over `quality` if present on the track. */
  selectedVariantId: string | null;
  quality: PlaybackQuality;
  /** Linear loudness normalization gain multiplier; see `playbackGain`. */
  gain: number;
  locale: string | undefined;
}

/** Resolves the audio URL to play for `track` given offline, variant, and quality preferences. */
export function playbackSource(track: Track, options: PlaybackMediaOptions): string | undefined {
  if (options.offlineUrl) {
    return options.offlineUrl;
  }
  const variants = (track.variants ?? []).filter(({ mediaType }) =>
    isStreamingMediaType(mediaType),
  );
  if (options.selectedVariantId) {
    const selected = variants.find(({ id }) => id === options.selectedVariantId);
    if (selected) {
      return selected.audioUrl;
    }
  }
  return pickAudioVariant(variants, options.quality)?.audioUrl;
}

/** Builds the `PlaybackMedia` descriptor for `track`, or returns undefined if it has no playable audio. */
export function playbackMedia(
  track: Track,
  options: PlaybackMediaOptions,
): PlaybackMedia | undefined {
  const source = playbackSource(track, options);
  if (!source) {
    return undefined;
  }
  const variant = track.variants?.find(({ audioUrl }) => audioUrl === source);
  const mediaArtwork = track.artwork ? pickArtworkSource(track.artwork.sources, 640) : undefined;
  return {
    source,
    title: track.title,
    artist: track.artist,
    album: track.album,
    albumId: track.albumId,
    artwork:
      options.artworkOverride ??
      (mediaArtwork ? (mediaArtwork.canonicalSrc ?? mediaArtwork.src) : undefined),
    mediaType: variant?.mediaType,
    byteSize: variant?.byteSize,
    durationSeconds: track.duration,
    gain: options.gain,
    locale: options.locale,
  };
}
