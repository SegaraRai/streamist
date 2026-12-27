import type { z } from "zod";

import type { DeviceId } from "../primitives.ts";
import {
  PLAYBACK_HISTORY_LIMIT,
  anchorPlaybackState,
  playbackPositionMs,
  type AnchoredPlaybackState,
  type PlaybackClientMessageSchema,
  type PlaybackCommand,
  type PlaybackCommandError,
  type PlaybackControlRequest,
  type PlaybackDevice,
  type PlaybackDeviceInfo,
  type PlaybackServerMessage,
  type PlaybackSession,
  type PlaybackState,
} from "./playback.ts";
import type { PlayPurgeRange } from "./plays.ts";

/** Grace period in milliseconds for a disconnected active player to reconnect before pausing. */
export const RECONNECT_GRACE_MILLIS = 15_000;

/**
 * Duration in milliseconds before a paused player becomes `dormant` and stops appearing as the
 * active player on other devices.
 */
export const PAUSED_PLAYER_MILLIS = 15 * 60_000;

/** Validated client WebSocket message with schema defaults applied. */
export type ParsedPlaybackClientMessage = z.output<typeof PlaybackClientMessageSchema>;

/** Abstract client connection interface managed by the hub host. */
export interface HubConnection {
  readonly id: string;
  /** Associated device ID, or null until the client sends `hello`. */
  readonly deviceId: DeviceId | null;
  /** Timestamp when this connection last received focus. */
  readonly focusedAt: number;
  send(message: PlaybackServerMessage): void;
  remember(deviceId: DeviceId | null, focusedAt: number): void;
}

/** Persistence adapter for hub state that must survive hibernation or restarts. */
export interface HubStore {
  session(): PlaybackSession;
  saveSession(session: PlaybackSession): void;
  device(deviceId: DeviceId): PlaybackDeviceInfo | null;
  saveDevice(device: PlaybackDeviceInfo): void;
  /** Schedules `alarm()`, or cancels it with null. */
  setAlarm(at: number | null): void;
}

export function playbackSummary(session: PlaybackSession) {
  const current = session.state?.queue.currentTrackId;
  const ids = session.history.map((item) => item.trackId);
  return {
    currentTrackId: current ?? null,
    playing: Boolean(session.activeConnectionId && session.state?.playing),
    revision: session.revision,
    trackIds: [...new Set(current ? [current, ...ids] : ids)],
  };
}

export const EMPTY_SESSION: PlaybackSession = {
  revision: 0,
  activeDeviceId: null,
  generation: 0,
  history: [],
  activeConnectionId: null,
  lastActiveDeviceId: null,
  state: null,
};

/** Returns `state` with `positionMs` projected to `now` and `anchorAt` updated to `now`. */
function reanchored(state: AnchoredPlaybackState, now: number): AnchoredPlaybackState {
  return {
    ...state,
    positionMs: playbackPositionMs(state, now),
    anchorAt: now,
  };
}

/** Updates `session.state` and maintains `pausedAt` while playback is paused. */
function withState(
  session: PlaybackSession,
  state: AnchoredPlaybackState | null,
  now: number,
): PlaybackSession {
  const { pausedAt, ...rest } = session;
  if (!state || state.playing) {
    return {
      ...rest,
      state,
    };
  }
  const stopped = session.state && !session.state.playing;
  return {
    ...rest,
    state,
    pausedAt: stopped ? (pausedAt ?? session.state?.anchorAt ?? now) : now,
  };
}

/** Returns the timestamp when a paused session becomes dormant, or null if playing or empty. */
function dormantAt({ state, pausedAt }: PlaybackSession): number | null {
  return state && !state.playing ? (pausedAt ?? state.anchorAt) + PAUSED_PLAYER_MILLIS : null;
}

/** Evaluates and sets `session.dormant` relative to `now`. */
function withDormancy(session: PlaybackSession, now: number): PlaybackSession {
  const { dormant: _, ...rest } = session;
  const at = dormantAt(rest);
  return at !== null && now >= at ? { ...rest, dormant: true } : rest;
}

/** Returns `activeDeviceId`, or null if the session is dormant. */
function shownDeviceId(session: PlaybackSession): DeviceId | null {
  return session.dormant ? null : session.activeDeviceId;
}

/** Returns the dormancy alarm timestamp if not yet dormant, or null otherwise. */
function dormancyAlarm(session: PlaybackSession): number | null {
  return session.dormant ? null : dormantAt(session);
}

/**
 * Per-account playback coordination state machine. Connection ownership stays in the host,
 * which supplies active connections on each event so the same code runs in hibernating Durable
 * Objects and in-memory test/web fixtures.
 */
export class PlaybackHub {
  readonly #connections: () => readonly HubConnection[];
  readonly #store: HubStore;
  readonly #now: () => number;

  constructor(connections: () => readonly HubConnection[], store: HubStore, now = Date.now) {
    this.#connections = connections;
    this.#store = store;
    this.#now = now;
  }

  /** Returns deduplicated connected devices with their active-player status. */
  devices(): PlaybackDevice[] {
    const session = this.#session();
    const ids = new Set(this.#identified().map(({ deviceId }) => deviceId));
    return [...ids].flatMap((deviceId) => {
      const device = this.#store.device(deviceId);
      return device ? [{ ...device, active: shownDeviceId(session) === deviceId }] : [];
    });
  }

  overview() {
    return {
      serverTime: this.#now(),
      devices: this.devices(),
      session: this.#session(),
    };
  }

  message(connection: HubConnection, message: ParsedPlaybackClientMessage): void {
    switch (message.type) {
      case "hello":
        this.#hello(connection, message.device, message.previousConnectionId);
        return;
      case "device":
        this.#updateDevice(connection, message);
        return;
      case "focus":
        connection.remember(connection.deviceId, this.#now());
        return;
      case "state":
        this.#reportState(
          connection,
          message.state,
          message.claim,
          message.generation,
          message.started,
        );
        return;
      case "command": {
        const error = this.#command(message.command, undefined, connection);
        connection.send({
          type: "result",
          commandId: message.commandId,
          error,
        });
        return;
      }
      case "transfer":
        // Ignore stale conditional transfers; the newer session update is already in flight.
        if (message.revision === undefined || message.revision === this.#session().revision) {
          this.transfer(message.deviceId, message.play, connection);
        }
        return;
    }
  }

  /** Executes an out-of-band command or transfer from the CLI or an agent tool. */
  control(request: PlaybackControlRequest): PlaybackCommandError | null {
    if (request.type === "transfer") {
      return this.transfer(request.deviceId, request.play, null);
    }
    return this.#command(request.command, request.deviceId);
  }

  close(connection: HubConnection): void {
    const session = this.#session();
    if (session.activeConnectionId === connection.id) {
      // Allow brief reconnects (e.g., page reload or network drop) before pausing via alarm.
      const now = this.#now();
      this.#save(
        {
          ...session,
          activeConnectionId: null,
          generation: session.generation + 1,
          // Anchor position to disconnect time so `alarm()` pauses at the exact drop point.
          state: session.state && reanchored(session.state, now),
        },
        connection,
      );
      this.#store.setAlarm(now + RECONNECT_GRACE_MILLIS);
    }
    if (connection.deviceId) {
      this.#broadcastDevices(connection);
    }
  }

  /** Removes purged play history entries from `session.history` and broadcasts if changed. */
  forgetHistory(erased: { playIds: readonly string[]; range: PlayPurgeRange | null }): void {
    const session = this.#session();
    const history = session.history.filter(
      ({ id, startedAt }) =>
        !erased.playIds.includes(id) &&
        !(erased.range && startedAt >= erased.range.from && startedAt < erased.range.until),
    );
    if (history.length !== session.history.length) {
      this.#save({
        ...session,
        history,
      });
    }
  }

  /** Handles scheduled alarm expiration (reconnect grace timeout or pause dormancy). */
  alarm(): void {
    const session = this.#session();
    if (!session.activeDeviceId) {
      return;
    }
    if (session.activeConnectionId) {
      if (session.dormant) {
        this.#save(session);
      }
      return;
    }
    const now = this.#now();
    const { state } = session;
    this.#save({
      // Keep position at disconnect time rather than advancing through the silent grace window.
      ...withState(session, state && { ...state, playing: false, anchorAt: now }, now),
      activeDeviceId: null,
    });
  }

  transfer(
    deviceId: DeviceId,
    play: boolean | undefined,
    from: HubConnection | null,
  ): PlaybackCommandError | null {
    const device = this.#store.device(deviceId);
    const target = from?.deviceId === deviceId ? from : this.#preferredConnection(deviceId);
    if (!device || !target) {
      return "unknown_device";
    }
    if (!device.canPlay) {
      return "not_playable";
    }
    const command: PlaybackCommand | null =
      play === true ? { type: "play" } : play === false ? { type: "pause" } : null;
    const session = this.#session();
    if (session.activeConnectionId === target.id) {
      if (session.dormant) {
        // Explicit transfer wakes the dormant player and resets its pause timer.
        this.#save({
          ...session,
          pausedAt: this.#now(),
        });
      }
      if (command) {
        target.send({
          type: "command",
          command,
        });
      }
      return null;
    }
    this.#activate(target, command);
    return null;
  }

  #hello(
    connection: HubConnection,
    device: PlaybackDeviceInfo,
    previousConnectionId: string | undefined,
  ): void {
    const known = this.#store.device(device.deviceId);
    // Preserve the device's previously reported volume if the new connection omits it.
    this.#store.saveDevice({ ...device, volume: device.volume ?? known?.volume ?? null });
    connection.remember(device.deviceId, this.#now());
    const session = this.#session();
    connection.send({
      type: "welcome",
      connectionId: connection.id,
      serverTime: this.#now(),
      devices: this.devices(),
      session,
    });
    this.#broadcastDevices(connection);
    const resumes =
      session.activeConnectionId === null ||
      (previousConnectionId !== undefined && session.activeConnectionId === previousConnectionId);
    if (session.activeDeviceId === device.deviceId && resumes && device.canPlay) {
      // Active player reconnected; resume ownership on the new connection and deactivate the old one.
      this.#activate(connection, null, true);
    }
  }

  #updateDevice(
    connection: HubConnection,
    change: { name?: string | undefined; volume?: number | undefined },
  ): void {
    const device = connection.deviceId ? this.#store.device(connection.deviceId) : null;
    if (!device) {
      return;
    }
    this.#store.saveDevice({
      ...device,
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.volume === undefined ? {} : { volume: change.volume }),
    });
    this.#broadcastDevices();
  }

  #reportState(
    connection: HubConnection,
    state: PlaybackState,
    claim: boolean,
    generation: number,
    started?: string,
  ): void {
    const session = this.#session();
    if (generation !== session.generation) {
      return;
    }
    const now = this.#now();
    const trackId = state.queue.currentTrackId;
    const history = session.history;
    const report = {
      ...withState(session, anchorPlaybackState(state, now), now),
      ...(started && state.playing && trackId && !history.some((item) => item.id === started)
        ? {
            history: [{ id: started, trackId, startedAt: now }, ...history].slice(
              0,
              PLAYBACK_HISTORY_LIMIT,
            ),
          }
        : {}),
    };
    if (session.activeConnectionId === connection.id) {
      this.#save(report);
      return;
    }
    // Non-active connections can only take over via `claim: true` when no other connection is playing.
    const device = connection.deviceId ? this.#store.device(connection.deviceId) : null;
    if (!claim || !device?.canPlay || (session.activeConnectionId && session.state?.playing)) {
      return;
    }
    const previous = this.#connection(session.activeConnectionId);
    this.#save(
      {
        ...report,
        activeDeviceId: device.deviceId,
        activeConnectionId: connection.id,
        generation: session.generation + 1,
        lastActiveDeviceId: device.deviceId,
      },
      connection,
    );
    previous?.send({
      type: "deactivate",
    });
  }

  #command(
    command: PlaybackCommand,
    preferredDeviceId?: DeviceId,
    from?: HubConnection,
  ): PlaybackCommandError | null {
    if (command.type === "setVolume") {
      const target = this.#volumeTarget(command.deviceId);
      if (!target) {
        return "unknown_device";
      }
      target.send({
        type: "command",
        command,
      });
      return null;
    }
    const session = this.#session();
    const playing = this.#connection(session.activeConnectionId);
    const local = from?.deviceId && this.#store.device(from.deviceId)?.canPlay ? from : null;
    // Treat a dormant player as inactive for commands originating from other playable devices.
    const vacant = !playing || session.dormant || !session.state;
    if (local && vacant && playing?.id !== local.id) {
      if (command.type === "pause") {
        return "no_active_device";
      }
      this.#activate(local, command);
      return null;
    }
    if (playing) {
      playing.send({
        type: "command",
        command,
      });
      return null;
    }
    // Without an active player, only playback-starting commands can auto-activate a device.
    if (
      command.type !== "play" &&
      command.type !== "playTracks" &&
      command.type !== "playContext"
    ) {
      return "no_active_device";
    }
    const deviceId = preferredDeviceId ?? session.lastActiveDeviceId;
    const target = deviceId ? this.#preferredConnection(deviceId) : null;
    if (!target) {
      return preferredDeviceId ? "unknown_device" : "no_active_device";
    }
    if (!target.deviceId || !this.#store.device(target.deviceId)?.canPlay) {
      return "not_playable";
    }
    this.#activate(target, command);
    return null;
  }

  /**
   * Assigns playback ownership to `target` and deactivates the previous connection.
   * Set `returns = true` when the same player is reconnecting rather than taking over.
   */
  #activate(target: HubConnection, command: PlaybackCommand | null, returns = false): void {
    const session = this.#session();
    const now = this.#now();
    const previous = this.#connection(session.activeConnectionId);
    // Re-anchor position to `now` for the new player; reset `pausedAt` on transfer, not on reconnect.
    const paused = !returns && session.state?.playing === false;
    const next = this.#save(
      {
        ...session,
        ...(paused ? { pausedAt: now } : {}),
        activeDeviceId: target.deviceId,
        activeConnectionId: target.id,
        generation: session.generation + 1,
        lastActiveDeviceId: target.deviceId,
        state: session.state && reanchored(session.state, now),
      },
      target,
    );
    if (previous && previous.id !== target.id) {
      previous.send({ type: "deactivate" });
    }
    target.send({ type: "activate", session: next, command });
  }

  #session(): PlaybackSession {
    return withDormancy(this.#store.session(), this.#now());
  }

  /** Persists the updated session with an incremented revision and broadcasts it (plus devices if active player changed). */
  #save(session: PlaybackSession, except?: HubConnection): PlaybackSession {
    // Compare against the previously stored session to detect dormancy transitions.
    const previous = this.#store.session();
    const next = withDormancy({ ...session, revision: session.revision + 1 }, this.#now());
    this.#store.saveSession(next);
    // Only update the dormancy alarm while an active connection exists; otherwise keep the reconnect alarm.
    if (next.activeConnectionId) {
      const alarm = dormancyAlarm(next);
      if (!previous.activeConnectionId || alarm !== dormancyAlarm(previous)) {
        this.#store.setAlarm(alarm);
      }
    }
    for (const connection of this.#identified()) {
      if (connection.id !== except?.id) {
        connection.send({
          type: "session",
          session: next,
        });
      }
    }
    if (shownDeviceId(next) !== shownDeviceId(previous)) {
      this.#broadcastDevices();
    }
    return next;
  }

  /** Broadcasts a library revision update to all identified connections. */
  libraryChanged(revision: number): void {
    for (const connection of this.#identified()) {
      connection.send({
        type: "library",
        revision,
      });
    }
  }

  /** Broadcasts a job status change notification to all identified connections. */
  jobsChanged(): void {
    for (const connection of this.#identified()) {
      connection.send({
        type: "jobs",
      });
    }
  }

  #broadcastDevices(except?: HubConnection): void {
    const devices = this.devices();
    for (const connection of this.#identified()) {
      if (connection.id !== except?.id) {
        connection.send({
          type: "devices",
          devices,
        });
      }
    }
  }

  #identified(): (HubConnection & { deviceId: DeviceId })[] {
    return this.#connections().filter(
      (connection): connection is HubConnection & { deviceId: DeviceId } =>
        connection.deviceId !== null,
    );
  }

  #connection(id: string | null): HubConnection | null {
    return id ? (this.#connections().find((connection) => connection.id === id) ?? null) : null;
  }

  /** Returns the most recently focused connection for `deviceId`, or null if none. */
  #preferredConnection(deviceId: DeviceId): HubConnection | null {
    return (
      this.#identified()
        .filter((connection) => connection.deviceId === deviceId)
        .toSorted((left, right) => right.focusedAt - left.focusedAt)[0] ?? null
    );
  }

  /** Volume changes go to the device's player, or else its foreground connection. */
  #volumeTarget(deviceId: DeviceId): HubConnection | null {
    const session = this.#session();
    const playing = this.#connection(session.activeConnectionId);
    return playing?.deviceId === deviceId ? playing : this.#preferredConnection(deviceId);
  }
}
