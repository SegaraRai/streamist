import {
  clearUpcoming,
  EMPTY_SESSION,
  enqueueTracks,
  moveEntry,
  nextEntry,
  PlaybackClientMessageSchema,
  PlaybackHub,
  playbackPositionMs,
  previousEntry,
  queueFromWire,
  queueToWire,
  removeEntries,
  setQueueShuffle,
  skipToEntry,
  startQueue,
  type AnchoredPlaybackState,
  type DeviceId,
  type HubConnection,
  type PlaybackClientMessage,
  type PlaybackCommand,
  type PlaybackDeviceInfo,
  type PlaybackServerMessage,
  type PlaybackSession,
  type PlaybackState,
  type PlayQueue,
} from "@streamist/core";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";

import type { PreviewDevice, PreviewPlayback } from "./scenarios.ts";

/**
 * A device the preview hub simulates. It plays nothing: it keeps the state a real player would
 * report and answers commands the way one does, so the page's remote controls work.
 */
class SimulatedDevice implements HubConnection {
  readonly id: string;
  deviceId: DeviceId | null = null;
  focusedAt = 0;
  readonly #info: PlaybackDeviceInfo;
  readonly #hub: () => PlaybackHub;
  #state: AnchoredPlaybackState | null = null;
  #active = false;

  constructor(id: string, info: PlaybackDeviceInfo, hub: () => PlaybackHub) {
    this.id = id;
    this.#info = info;
    this.#hub = hub;
  }

  connect(): void {
    this.#hub().message(this, {
      type: "hello",
      device: this.#info,
    });
  }

  /** Starts playing by itself, as a player someone pressed play on. */
  play(state: PlaybackState): void {
    this.#active = true;
    this.#state = { ...state, anchorAt: Date.now() };
    this.#report(true);
  }

  send(message: PlaybackServerMessage): void {
    // A real device answers after the hub's message, never inside it.
    queueMicrotask(() => this.#receive(message));
  }

  remember(deviceId: DeviceId | null, focusedAt: number): void {
    this.deviceId = deviceId;
    this.focusedAt = focusedAt;
  }

  #receive(message: PlaybackServerMessage): void {
    switch (message.type) {
      case "activate":
        this.#active = true;
        this.#state = message.session.state && { ...message.session.state, anchorAt: Date.now() };
        if (message.command) {
          this.#run(message.command);
        }
        this.#report();
        return;
      case "deactivate":
        this.#active = false;
        return;
      case "command":
        this.#run(message.command);
        if (this.#active) {
          this.#report();
        }
        return;
      default:
        return;
    }
  }

  #run(command: PlaybackCommand): void {
    if (command.type === "setVolume") {
      this.#hub().message(this, { type: "device", volume: command.volume });
      return;
    }
    const state = this.#state;
    if (!state) {
      if (command.type === "playTracks") {
        this.#state = {
          queue: queueToWire(startQueue(command.trackIds, command.index, { shuffle: false })),
          playing: true,
          positionMs: 0,
          repeat: "off",
          shuffled: false,
          anchorAt: Date.now(),
        };
      }
      return;
    }
    const now = Date.now();
    const position = playbackPositionMs(state, now);
    const queue = queueFromWire(state.queue);
    const at = (changes: Partial<AnchoredPlaybackState>, next?: PlayQueue) => {
      this.#state = {
        ...state,
        positionMs: position,
        anchorAt: now,
        ...changes,
        ...(next ? { queue: queueToWire(next) } : {}),
      };
    };
    const options = { repeat: state.repeat, shuffle: state.shuffled };
    switch (command.type) {
      case "play":
        at({ playing: true });
        return;
      case "pause":
        at({ playing: false });
        return;
      case "seek":
        at({ positionMs: command.positionMs });
        return;
      case "next": {
        const { queue: next, ended } = nextEntry(queue, options);
        at({ positionMs: 0, playing: state.playing && !ended }, next);
        return;
      }
      case "previous": {
        const previous = position > 3_000 ? null : previousEntry(queue);
        at({ positionMs: 0 }, previous ?? undefined);
        return;
      }
      case "playTracks":
        at(
          { positionMs: 0, playing: true },
          startQueue(command.trackIds, command.index, {
            shuffle: state.shuffled,
            context: command.context ?? null,
          }),
        );
        return;
      case "skipToEntry": {
        const next = skipToEntry(queue, command.entryId);
        if (next) {
          at({ positionMs: 0, playing: true }, next);
        }
        return;
      }
      case "setRepeat":
        at({ repeat: command.repeat });
        return;
      case "setShuffle":
        at({ shuffled: command.shuffled }, setQueueShuffle(queue, command.shuffled));
        return;
      case "enqueue":
        at({}, enqueueTracks(queue, command.trackIds, command.next));
        return;
      case "removeEntries": {
        const result = removeEntries(queue, command.entryIds);
        at(result.currentRemoved ? { positionMs: 0 } : {}, result.queue);
        return;
      }
      case "moveEntry":
        at({}, moveEntry(queue, command.entryId, command.to));
        return;
      case "clearQueue":
        at({}, clearUpcoming(queue));
        return;
    }
  }

  #report(claim = false): void {
    const state = this.#state;
    if (!state) {
      return;
    }
    this.#hub().message(this, {
      type: "state",
      claim,
      state: {
        queue: state.queue,
        playing: state.playing,
        positionMs: playbackPositionMs(state, Date.now()),
        repeat: state.repeat,
        shuffled: state.shuffled,
      },
    });
  }
}

/** This page's connection to the preview hub: messages reach the app as a socket's would. */
class PageConnection implements HubConnection {
  readonly id = "preview-page";
  deviceId: DeviceId | null = null;
  focusedAt = 0;
  readonly #receive: (message: PlaybackServerMessage) => void;

  constructor(receive: (message: PlaybackServerMessage) => void) {
    this.#receive = receive;
  }

  send(message: PlaybackServerMessage): void {
    // Through JSON, as over a socket, so no state is shared by reference.
    const copy = JSON.parse(JSON.stringify(message)) as PlaybackServerMessage;
    queueMicrotask(() => this.#receive(copy));
  }

  remember(deviceId: DeviceId | null, focusedAt: number): void {
    this.deviceId = deviceId;
    this.focusedAt = focusedAt;
  }
}

/**
 * A playback hub that runs in the page, with the devices a preview scenario names. It runs the
 * API's own hub state machine, so the page behaves as it would against an instance.
 */
export class FixturePlaybackLink implements PlaybackLink {
  readonly #handlers: PlaybackConnectHandlers;
  readonly #devices: readonly PreviewDevice[];
  readonly #playback: PreviewPlayback | null;
  readonly #online: boolean;
  #hub: PlaybackHub | null = null;
  #page: PageConnection | null = null;
  #connections: HubConnection[] = [];
  #session: PlaybackSession = EMPTY_SESSION;
  #commandId = 0;
  readonly #pending = new Map<
    string,
    (error: Awaited<ReturnType<PlaybackLink["command"]>>) => void
  >();

  constructor(
    handlers: PlaybackConnectHandlers,
    scenario: {
      online: boolean;
      devices: readonly PreviewDevice[];
      playback: PreviewPlayback | null;
    },
  ) {
    this.#handlers = handlers;
    this.#online = scenario.online;
    this.#devices = scenario.devices;
    this.#playback = scenario.playback;
  }

  get connectionId(): string | null {
    return this.#page?.deviceId ? this.#page.id : null;
  }

  serverNow(): number {
    return Date.now();
  }

  start(): void {
    if (!this.#online) {
      this.#handlers.onConnection("disconnected");
      return;
    }
    const devices = new Map<string, { info: PlaybackDeviceInfo; focusedAt: number }>();
    const hub = new PlaybackHub(() => this.#connections, {
      session: () => this.#session,
      saveSession: (session) => {
        this.#session = session;
      },
      device: (deviceId) => devices.get(deviceId)?.info ?? null,
      saveDevice: (info) => {
        devices.set(info.deviceId, { info, focusedAt: Date.now() });
      },
      // The preview never waits for a dropped device.
      setAlarm: () => {},
    });
    this.#hub = hub;
    const page = new PageConnection((message) => this.#receive(message));
    this.#page = page;
    this.#connections.push(page);
    this.#handlers.onConnection("connecting");
    const self = this.#handlers.device();
    for (const [index, device] of this.#devices.entries()) {
      const info: PlaybackDeviceInfo =
        device.sameDevice === true
          ? { ...self, name: self.name }
          : {
              deviceId: device.deviceId,
              name: device.name,
              kind: device.kind,
              canPlay: device.canPlay ?? true,
              volume: device.volume ?? null,
            };
      const simulated = new SimulatedDevice(`preview-device-${String(index)}`, info, () => hub);
      this.#connections.push(simulated);
      simulated.connect();
      if (this.#playback && this.#playback.deviceIndex === index) {
        simulated.play(this.#playback.state);
      }
    }
    hub.message(page, { type: "hello", device: self });
  }

  stop(): void {
    this.#connections = [];
    this.#hub = null;
    this.#page = null;
    this.#handlers.onConnection("disconnected");
  }

  reportState(state: PlaybackState, claim = false): void {
    this.#send({ type: "state", state, claim });
  }

  command(command: PlaybackCommand): Promise<Awaited<ReturnType<PlaybackLink["command"]>>> {
    if (!this.#page) {
      return Promise.resolve("offline");
    }
    const commandId = String(++this.#commandId);
    return new Promise((resolve) => {
      this.#pending.set(commandId, resolve);
      this.#send({ type: "command", commandId, command });
    });
  }

  transfer(deviceId: DeviceId, play?: boolean): void {
    this.#send({ type: "transfer", deviceId, ...(play === undefined ? {} : { play }) });
  }

  updateDevice(change: { name?: string; volume?: number }): void {
    this.#send({ type: "device", ...change });
  }

  focus(): void {
    this.#send({ type: "focus" });
  }

  #send(message: PlaybackClientMessage): void {
    const hub = this.#hub;
    const page = this.#page;
    if (!hub || !page) {
      return;
    }
    hub.message(page, PlaybackClientMessageSchema.parse(message));
  }

  #receive(message: PlaybackServerMessage): void {
    switch (message.type) {
      case "welcome":
        this.#handlers.onConnection("connected");
        this.#handlers.onDevices(message.devices);
        this.#handlers.onSession(message.session);
        return;
      case "devices":
        this.#handlers.onDevices(message.devices);
        return;
      case "session":
        this.#handlers.onSession(message.session);
        return;
      case "activate":
        this.#handlers.onSession(message.session);
        this.#handlers.onActivate(message.session, message.command);
        return;
      case "deactivate":
        this.#handlers.onDeactivate();
        return;
      case "command":
        this.#handlers.onCommand(message.command);
        return;
      case "result":
        this.#pending.get(message.commandId)?.(message.error);
        this.#pending.delete(message.commandId);
        return;
    }
  }
}
