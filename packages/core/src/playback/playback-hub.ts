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

/** How long a playing device may reconnect before playback pauses. */
export const RECONNECT_GRACE_MILLIS = 15_000;

/**
 * How long a paused player keeps playback: until then, starting playback on another device
 * resumes it where it paused, and afterwards the device that starts it plays.
 */
export const PAUSED_PLAYER_MILLIS = 15 * 60_000;

/** One client connection, as the hub sees it. */
export interface HubConnection {
  readonly id: string;
  /** Null until the connection says hello. */
  readonly deviceId: DeviceId | null;
  /** When the connection last came to the foreground. */
  readonly focusedAt: number;
  send(message: PlaybackServerMessage): void;
  remember(deviceId: DeviceId | null, focusedAt: number): void;
}

/** Where the hub keeps what must outlive its memory. */
export interface HubStore {
  session(): PlaybackSession;
  saveSession(session: PlaybackSession): void;
  device(deviceId: DeviceId): PlaybackDeviceInfo | null;
  saveDevice(device: PlaybackDeviceInfo): void;
  /** Schedules `alarm()`, or cancels it with null. */
  setAlarm(at: number | null): void;
}

/** A client message as the hub reads it, with its defaults applied. */
export type ParsedPlaybackClientMessage = z.output<typeof PlaybackClientMessageSchema>;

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

/** The same state, told from where it stands now. */
function reanchored(state: AnchoredPlaybackState, now: number): AnchoredPlaybackState {
  return {
    ...state,
    positionMs: playbackPositionMs(state, now),
    anchorAt: now,
  };
}

/** The session with `state`, remembering since when playback has been stopped. */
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

/**
 * The playback state machine of one account. It owns no connection: its host hands it the open
 * connections on every event, so it works the same after the API's Durable Object hibernates and
 * in the web app's fixtures, which run it in memory.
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

  /** The connected devices; connections of one device count once. */
  devices(): PlaybackDevice[] {
    const session = this.#store.session();
    const ids = new Set(this.#identified().map(({ deviceId }) => deviceId));
    return [...ids].flatMap((deviceId) => {
      const device = this.#store.device(deviceId);
      return device ? [{ ...device, active: session.activeDeviceId === deviceId }] : [];
    });
  }

  overview() {
    return {
      serverTime: this.#now(),
      devices: this.devices(),
      session: this.#store.session(),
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
        // The session that replaced the one it was decided on is on its way to the sender.
        if (message.revision === undefined || message.revision === this.#store.session().revision) {
          this.transfer(message.deviceId, message.play, connection);
        }
        return;
    }
  }

  /** A command or transfer from outside a connection: the CLI or an agent. */
  control(request: PlaybackControlRequest): PlaybackCommandError | null {
    if (request.type === "transfer") {
      return this.transfer(request.deviceId, request.play, null);
    }
    return this.#command(request.command, request.deviceId);
  }

  close(connection: HubConnection): void {
    const session = this.#store.session();
    if (session.activeConnectionId === connection.id) {
      // A reload or a dropped network reconnects; pause only when the device does not return.
      const now = this.#now();
      this.#save(
        {
          ...session,
          activeConnectionId: null,
          generation: session.generation + 1,
          // Anchored to when it was lost, which is where `alarm` pauses it.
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

  /** Forgets the recent tracks that the listener erased from the history. */
  forgetHistory(erased: { playIds: readonly string[]; range: PlayPurgeRange | null }): void {
    const session = this.#store.session();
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

  /** The reconnect grace ended. */
  alarm(): void {
    const session = this.#store.session();
    if (!session.activeDeviceId || session.activeConnectionId) {
      return;
    }
    const now = this.#now();
    const { state } = session;
    this.#save({
      // Where the device was lost: what would have played since, nobody has heard.
      ...withState(session, state && { ...state, playing: false, anchorAt: now }, now),
      activeDeviceId: null,
    });
    this.#broadcastDevices();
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
    const session = this.#store.session();
    if (session.activeConnectionId === target.id) {
      if (command) {
        target.send({ type: "command", command });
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
    // A device keeps the volume it last reported; a new connection may not know it yet.
    this.#store.saveDevice({ ...device, volume: device.volume ?? known?.volume ?? null });
    connection.remember(device.deviceId, this.#now());
    const session = this.#store.session();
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
      // The playing device came back: it plays on, and its old connection, if still open, stops.
      this.#activate(connection, null);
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
    const session = this.#store.session();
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
    // Otherwise only a claim counts; a stale player that lost a transfer is ignored.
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
    this.#store.setAlarm(null);
    previous?.send({ type: "deactivate" });
    if (session.activeDeviceId !== device.deviceId) {
      this.#broadcastDevices();
    }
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
      target.send({ type: "command", command });
      return null;
    }
    const session = this.#store.session();
    const playing = this.#connection(session.activeConnectionId);
    const starts = ["play", "playTracks", "playContext", "skipToEntry"].includes(command.type);
    const local = from?.deviceId && this.#store.device(from.deviceId)?.canPlay ? from : null;
    // A player paused a while ago has been left; starting playback elsewhere takes it over.
    const left =
      !session.state?.playing &&
      this.#now() - (session.pausedAt ?? session.state?.anchorAt ?? 0) >= PAUSED_PLAYER_MILLIS;
    if (local && (!playing || (starts && left && playing.id !== local.id))) {
      if (!playing && command.type === "pause") {
        return "no_active_device";
      }
      this.#activate(local, command);
      return null;
    }
    if (playing) {
      playing.send({ type: "command", command });
      return null;
    }
    // With no player, only starting playback means anything: it starts on a device.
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

  /** Makes a connection the player, stopping the one that played. */
  #activate(target: HubConnection, command: PlaybackCommand | null): void {
    const session = this.#store.session();
    const now = this.#now();
    const previous = this.#connection(session.activeConnectionId);
    // The new player starts where the old one stands; it reports its own state once loaded.
    // A device that takes over paused counts as paused from now; a reconnect changes nothing.
    const moved = session.activeDeviceId !== target.deviceId && session.state?.playing === false;
    const next = this.#save(
      {
        ...session,
        ...(moved ? { pausedAt: now } : {}),
        activeDeviceId: target.deviceId,
        activeConnectionId: target.id,
        generation: session.generation + 1,
        lastActiveDeviceId: target.deviceId,
        state: session.state && reanchored(session.state, now),
      },
      target,
    );
    this.#store.setAlarm(null);
    if (previous && previous.id !== target.id) {
      previous.send({ type: "deactivate" });
    }
    target.send({ type: "activate", session: next, command });
    if (session.activeDeviceId !== target.deviceId) {
      this.#broadcastDevices();
    }
  }

  /** Stores a session with the next revision and sends it to every device. */
  #save(session: PlaybackSession, except?: HubConnection): PlaybackSession {
    const next = {
      ...session,
      revision: session.revision + 1,
    };
    this.#store.saveSession(next);
    for (const connection of this.#identified()) {
      if (connection.id !== except?.id) {
        connection.send({ type: "session", session: next });
      }
    }
    return next;
  }

  /** Every connected page hears that the library reached `revision`. */
  libraryChanged(revision: number): void {
    for (const connection of this.#identified()) {
      connection.send({ type: "library", revision });
    }
  }

  /** Every connected page hears that the account's imports moved on. */
  jobsChanged(): void {
    for (const connection of this.#identified()) {
      connection.send({ type: "jobs" });
    }
  }

  #broadcastDevices(except?: HubConnection): void {
    const devices = this.devices();
    for (const connection of this.#identified()) {
      if (connection.id !== except?.id) {
        connection.send({ type: "devices", devices });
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

  /** The connection of a device that should play: the one last in the foreground. */
  #preferredConnection(deviceId: DeviceId): HubConnection | null {
    return (
      this.#identified()
        .filter((connection) => connection.deviceId === deviceId)
        .toSorted((left, right) => right.focusedAt - left.focusedAt)[0] ?? null
    );
  }

  /** Volume changes go to the device's player, or else its foreground connection. */
  #volumeTarget(deviceId: DeviceId): HubConnection | null {
    const session = this.#store.session();
    const playing = this.#connection(session.activeConnectionId);
    return playing?.deviceId === deviceId ? playing : this.#preferredConnection(deviceId);
  }
}
