import type { Track } from "@streamist/client";
import type { PlaybackContext } from "@streamist/core";

import type { Normalization } from "#lib/settings/device-settings.ts";

/** The loudness tracks are played at. Players only turn down, so quieter ones stay as they are. */
export const TARGET_LUFS = -14;

/** Contexts whose natural order keeps the tracks of an album together, as the album has them. */
const ALBUM_ORDERED: readonly PlaybackContext["kind"][] = ["album", "artist", "library"];

/** Whether an entry of the queue plays between its neighbours on the album. */
export function playsInAlbumOrder(
  context: PlaybackContext | null,
  options: { shuffled: boolean; userQueued: boolean },
): boolean {
  return (
    context !== null &&
    ALBUM_ORDERED.includes(context.kind) &&
    !options.shuffled &&
    !options.userQueued
  );
}

/**
 * The factor, at most 1, that brings a track down to {@link TARGET_LUFS}. By album, the tracks
 * keep the differences in loudness they were mastered with.
 */
export function playbackGain(
  loudness: Track["loudness"],
  normalization: Normalization,
  inAlbumOrder: boolean,
): number {
  if (normalization === "off") {
    return 1;
  }
  const byAlbum = normalization === "album" || (normalization === "auto" && inAlbumOrder);
  const lufs = (byAlbum ? loudness?.albumLufs : null) ?? loudness?.trackLufs;
  // Silence has no loudness.
  return lufs == null ? 1 : Math.min(1, 10 ** ((TARGET_LUFS - lufs) / 20));
}
