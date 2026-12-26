import type { LyricsLine } from "@streamist/core/media";

/** How long a reported position is trusted to run on: longer than any device takes to report. */
const MAX_AHEAD_MS = 1_000;

/**
 * Times the lines that start soon after a reported position, while it plays on. Players report
 * their position two to four times a second, which the lines would visibly trail.
 */
export function timeLines(
  lines: readonly LyricsLine[],
  positionMs: number,
  /** How far past the position it was before, when it plays on from there. */
  aheadMs: number,
  /** Called with how far past the position a line starts, when it does. */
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
