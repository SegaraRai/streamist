import type { ContextResolver } from "@streamist/core/playback";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";

export const fixturesEnabled = false as const;

export function createFixturePlaybackLink(
  _handlers: PlaybackConnectHandlers,
  _resolve: ContextResolver,
): PlaybackLink | null {
  return null;
}
