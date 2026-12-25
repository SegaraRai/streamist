import type { PlaybackPresentationModel } from "@streamist/client/playback-presentation";
import { lyricsLineAt } from "@streamist/core";
import { untrack } from "svelte";

import { timeLines } from "./lyrics-timing.ts";

/**
 * Follows the line of the current lyrics that is sung. Call it while a component is set up.
 */
export function currentLyricsLine<TTrack>(playback: PlaybackPresentationModel<TTrack>): {
  /** The index among the lines, or -1 before the first and for lyrics that are not timed. */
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
    // Pausing keeps the line that was reached, as it may report no new position.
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
