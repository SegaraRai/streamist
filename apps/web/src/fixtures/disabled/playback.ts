import type { ContextResolver, TrackId } from "@streamist/core";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";

export const fixturesEnabled = false as const;

export function createFixturePlaybackLink(
  _handlers: PlaybackConnectHandlers,
  _trackIds: readonly TrackId[],
  _resolve: ContextResolver,
): PlaybackLink | null {
  return null;
}
