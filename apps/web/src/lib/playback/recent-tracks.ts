import type { Track } from "@streamist/client";

/**
 * Builds the home page's recent tracks list: the locally active track first, followed by hub
 * playback history (newest first, deduplicated). Placing `current` first keeps the list accurate
 * while offline before the hub receives updates.
 */
export function recentTracks(
  current: Track | null,
  playedIds: readonly string[],
  library: Pick<ReadonlyMap<string, Track>, "get">,
  limit: number,
): Track[] {
  const played = playedIds.flatMap((id) => library.get(id) ?? []);
  const tracks = new Map(
    (current ? [current, ...played] : played).map((track) => [track.id, track]),
  );
  return [...tracks.values()].slice(0, limit);
}
