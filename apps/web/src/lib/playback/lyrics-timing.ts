import type { LyricsLine } from "@streamist/core/media";

/** Maximum extrapolation window past the last reported position (longer than typical player update intervals). */
const MAX_AHEAD_MS = 1_000;

/**
 * Schedules timers for lyric lines starting shortly after `positionMs`. Because audio backends
 * report position only 2-4 times per second, extrapolating prevents lyric highlights from lagging.
 */
export function timeLines(
  lines: readonly LyricsLine[],
  positionMs: number,
  /** Elapsed milliseconds already extrapolated past `positionMs`. */
  aheadMs: number,
  /** Invoked with the new offset past `positionMs` when a lyric line starts. */
  onstart: (aheadMs: number) => void,
): () => void {
  const since = performance.now() - aheadMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function waitForNext(reached: number) {
    const next = lines.find(({ startMs }) => startMs > reached);
    if (!next || next.startMs - positionMs > MAX_AHEAD_MS) {
      return;
    }
    const ahead = next.startMs - positionMs;
    timer = setTimeout(
      () => {
        onstart(ahead);
        waitForNext(next.startMs);
      },
      ahead - (performance.now() - since),
    );
  }
  waitForNext(positionMs + aheadMs);
  return () => {
    clearTimeout(timer);
  };
}
