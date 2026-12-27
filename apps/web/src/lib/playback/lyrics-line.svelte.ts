import { lyricsLineAt } from "@streamist/core/media";
import { untrack } from "svelte";

import { timeLines } from "./lyrics-timing.ts";
import type { PlaybackPresentationModel } from "./player/playback-presentation.ts";

/**
 * Tracks the active timed lyric line for the current track. Must be called during component initialization.
 */
export function currentLyricsLine<TTrack>(playback: PlaybackPresentationModel<TTrack>): {
  /** Zero-based index of the active lyric line, or -1 before the first line or for untimed lyrics. */
  readonly index: number;
} {
  let aheadMs = $state(0);

  const lines = $derived(playback.lyrics?.lines ?? null);
  const positionMs = $derived(playback.positionSeconds * 1000);
  const playing = $derived(playback.playing);
  const index = $derived(lines ? lyricsLineAt(lines, positionMs + aheadMs) : -1);

  let reportedMs: number | null = null;

  $effect(() => {
    if (positionMs !== reportedMs) {
      reportedMs = positionMs;
      aheadMs = 0;
    }
    // Preserve the current line while paused since no new position updates arrive.
    if (!playing || !lines) {
      return undefined;
    }
    return timeLines(
      lines,
      positionMs,
      untrack(() => aheadMs),
      (ahead) => {
        aheadMs = ahead;
      },
    );
  });

  return {
    get index() {
      return index;
    },
  };
}
