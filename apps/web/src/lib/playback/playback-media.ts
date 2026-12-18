import type { PlaybackMedia } from "@streamist/client/playback";
import { isStreamingMediaType, pickArtworkSource } from "@streamist/core";

import type { PlaybackQuality } from "#lib/settings/device-settings.ts";
import type { Track } from "#lib/types.ts";

export interface PlaybackMediaOptions {
  /** The track's file saved on this device, which wins over every stream. */
  offlineUrl?: string | undefined;
  /** Pre-converted artwork (e.g. a JPEG data URL for Windows SMTC). */
  artworkOverride?: string | undefined;
  /** A variant the listener picked; it wins over the quality setting while the track has it. */
  selectedVariantId: string | null;
  quality: PlaybackQuality;
  locale: string | undefined;
}

/** The URL this device plays a track from. */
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
  if (options.quality === "low" || options.quality === "high") {
    const purpose = options.quality === "low" ? "stream" : "download";
    return (
      variants.find(
        (variant) =>
          variant.format.toLowerCase() === "opus" &&
          variant.purpose === purpose &&
          variant.mediaType.startsWith("audio/webm"),
      )?.audioUrl ?? track.audioUrl
    );
  }
  return track.audioUrl ?? variants.at(0)?.audioUrl;
}

/** What the playback backend loads for a track, or nothing when the track has no audio. */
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
    artwork:
      options.artworkOverride ??
      (mediaArtwork ? (mediaArtwork.canonicalSrc ?? mediaArtwork.src) : undefined),
    mediaType: variant?.mediaType,
    byteSize: variant?.byteSize,
    durationSeconds: track.duration,
    locale: options.locale,
  };
}
