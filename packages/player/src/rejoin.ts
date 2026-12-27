import type { PlaybackSession } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

/** Local playback state held by this device when reconnecting to the hub. */
export interface HeldPlayback {
  readonly deviceId: DeviceId;
  readonly playing: boolean;
  /** True if local playback changed while disconnected, making local state newer than the hub's. */
  readonly ahead: boolean;
  /** True if the hub session still lists this device's disconnected connection as active. */
  readonly wasPlayer: boolean;
}

/** Returns whether another device/tab owns the hub session and whether it is playing or paused. */
function otherPlayer(held: HeldPlayback, session: PlaybackSession): "none" | "paused" | "playing" {
  // Without an activeConnectionId, the hub is still waiting for `activeDeviceId` to reconnect.
  const other = session.activeConnectionId
    ? !held.wasPlayer
    : session.activeDeviceId !== null && session.activeDeviceId !== held.deviceId;
  if (!other) {
    return "none";
  }
  return session.state?.playing ? "playing" : "paused";
}

/**
 * Decides whether a reconnecting device should keep its local playback instead of adopting the
 * hub's session:
 *
 * | Local state             | Other player   | Winner     |
 * | ----------------------- | -------------- | ---------- |
 * | playing                 | playing        | hub        |
 * | playing                 | paused, none   | local      |
 * | paused, changed offline | none since     | local      |
 * | paused, changed offline | any since      | hub        |
 * | paused, unchanged       | any, none      | hub        |
 */
export function keepsOwnPlayback(held: HeldPlayback, session: PlaybackSession): boolean {
  const other = otherPlayer(held, session);
  if (held.playing) {
    return other !== "playing";
  }
  return held.ahead && other === "none" && session.lastActiveDeviceId === held.deviceId;
}
