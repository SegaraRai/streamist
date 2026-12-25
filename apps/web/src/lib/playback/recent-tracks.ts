import type { Track } from "@streamist/client";

/**
 * What the home page offers to go on with: the player's track, then those played before it, the
 * newest first. The player says itself what it plays, as the hub does not hear of it while the
 * connection is lost.
 */
export function recentTracks(
  current: Track | null,
  playedIds: readonly string[],
  library: ReadonlyMap<string, Track>,
  limit: number,
): Track[] {
  const played = playedIds.flatMap((id) => library.get(id) ?? []);
  const tracks = new Map(
    (current ? [current, ...played] : played).map((track) => [track.id, track]),
  );
  return [...tracks.values()].slice(0, limit);
}
