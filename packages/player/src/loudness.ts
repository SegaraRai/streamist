import type { Track } from "@streamist/client/library";
import type { PlaybackContext } from "@streamist/core/playback";

import type { Normalization } from "./settings.ts";

/** Target playback loudness in LUFS. Normalization only attenuates; quieter tracks stay at unity gain. */
export const TARGET_LUFS = -14;

/** Context kinds whose natural order preserves album track order. */
const ALBUM_ORDERED: ReadonlySet<PlaybackContext["kind"]> = new Set(["album", "artist", "library"]);

/** Returns true when the queue entry is playing sequentially in its album's track order. */
export function playsInAlbumOrder(
  context: PlaybackContext | null,
  options: { shuffled: boolean; userQueued: boolean },
): boolean {
  return (
    context !== null && ALBUM_ORDERED.has(context.kind) && !options.shuffled && !options.userQueued
  );
}

/**
 * Returns a linear gain multiplier (<= 1) to attenuate a track to {@link TARGET_LUFS}.
 * Album mode preserves relative loudness differences across tracks on the same album.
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
