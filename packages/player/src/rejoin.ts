import type { PlaybackSession } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

/** What this device has when it is back at the hub. */
export interface HeldPlayback {
  readonly deviceId: DeviceId;
  readonly playing: boolean;
  /** Whether it went on by itself while the hub was away, which knows less than it then. */
  readonly ahead: boolean;
  /** Whether the session still names the connection that this device lost as the player. */
  readonly wasPlayer: boolean;
}

/** What the hub's session has beside this device: another player, in what state, or none. */
function otherPlayer(held: HeldPlayback, session: PlaybackSession): "none" | "paused" | "playing" {
  // Without a connection, the hub still waits for the active device to come back.
  const other = session.activeConnectionId
    ? !held.wasPlayer
    : session.activeDeviceId !== null && session.activeDeviceId !== held.deviceId;
  if (!other) {
    return "none";
  }
  return session.state?.playing ? "playing" : "paused";
}

/**
 * Whether a device that is back at the hub goes on with what it has, rather than with the hub's
 * session:
 *
 * | Here                    | Another player | Goes on with |
 * | ----------------------- | -------------- | ------------ |
 * | playing                 | playing        | the hub's    |
 * | playing                 | paused, none   | its own      |
 * | paused, went on before  | none since     | its own      |
 * | paused, went on before  | any since      | the hub's    |
 * | paused all along        | any, none      | the hub's    |
 */
export function keepsOwnPlayback(held: HeldPlayback, session: PlaybackSession): boolean {
  const other = otherPlayer(held, session);
  if (held.playing) {
    return other !== "playing";
  }
  return held.ahead && other === "none" && session.lastActiveDeviceId === held.deviceId;
}
