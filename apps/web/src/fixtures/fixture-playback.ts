import {
  EMPTY_SESSION,
  PlaybackClientMessageSchema,
  PlaybackHub,
  editSharedQueue,
  nextSharedQueue,
  playbackPositionMs,
  previousSharedQueue,
  removeFromSharedQueue,
  sharedQueueFromWire,
  skipSharedQueue,
  startSharedQueue,
  type AnchoredPlaybackState,
  type ContextResolver,
  type HubConnection,
  type PlaybackClientMessage,
  type PlaybackCommand,
  type PlaybackDeviceInfo,
  type PlaybackServerMessage,
  type PlaybackSession,
  type PlaybackState,
  type SharedQueue,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";

import type { PreviewDevice, PreviewPlayback } from "./scenarios.ts";

/**
 * Simulated remote device connected to the preview hub. Produces no audio, but tracks playback
 * state and responds to commands like a real player so remote controls work in previews.
 */
class SimulatedDevice implements HubConnection {
  readonly id: string;
  deviceId: DeviceId | null = null;
  focusedAt = 0;
  readonly #info: PlaybackDeviceInfo;
  readonly #hub: () => PlaybackHub;
  readonly #resolve: ContextResolver;
  #state: AnchoredPlaybackState | null = null;
  /** Snapshot of the queue described by `#state`, used to replay only changed commands. */
  #shared: SharedQueue | undefined;
  #active = false;
  #generation = 0;

  constructor(
    id: string,
    info: PlaybackDeviceInfo,
    hub: () => PlaybackHub,
    resolve: ContextResolver,
  ) {
    this.id = id;
    this.#info = info;
    this.#hub = hub;
    this.#resolve = resolve;
  }

  connect(): void {
    this.#hub().message(this, {
      type: "hello",
      device: this.#info,
    });
  }

  /** Initiates local playback on this simulated device. */
  play(state: PlaybackState): void {
    this.#active = true;
    this.#state = { ...state, anchorAt: Date.now() };
    this.#report(true);
    // The hub does not echo back the generation incremented by a device's own claim.
    this.#generation++;
  }

  send(message: PlaybackServerMessage): void {
    // Deliver asynchronously to match a real device responding after the hub message completes.
    queueMicrotask(() => this.#receive(message));
  }

  remember(deviceId: DeviceId | null, focusedAt: number): void {
    this.deviceId = deviceId;
    this.focusedAt = focusedAt;
  }

  #receive(message: PlaybackServerMessage): void {
    switch (message.type) {
      case "welcome":
      case "session":
        // Guard against a welcome message arriving before an immediately following claim.
        this.#generation = Math.max(this.#generation, message.session.generation);
        return;
      case "activate":
        this.#active = true;
        this.#generation = message.session.generation;
        this.#state = message.session.state && {
          ...message.session.state,
          anchorAt: Date.now(),
        };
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
      this.#hub().message(this, {
        type: "device",
        volume: command.volume,
      });
      return;
    }
    const state = this.#state;
    const resolve = this.#resolve;
    const started = (shared: SharedQueue) => {
      const now = Date.now();
      this.#state = {
        queue: shared.wire,
        playing: true,
        positionMs: 0,
        repeat: state?.repeat === "one" ? "all" : (state?.repeat ?? "off"),
        shuffled: state?.shuffled ?? false,
        anchorAt: now,
      };
      this.#shared = shared;
    };
    if (command.type === "playTracks") {
      started(
        startSharedQueue(
          { context: command.context ?? null, trackIds: command.trackIds },
          { index: command.index },
          { shuffle: state?.shuffled ?? false, resolve },
        ),
      );
      return;
    }
    if (command.type === "playContext") {
      started(
        startSharedQueue(
          { context: command.context },
          { index: command.index, trackId: command.trackId },
          { shuffle: state?.shuffled ?? false, resolve },
        ),
      );
      return;
    }
    if (!state) {
      return;
    }
    const now = Date.now();
    const position = playbackPositionMs(state, now);
    const shared = sharedQueueFromWire(state.queue, resolve, this.#shared);
    const at = (changes: Partial<AnchoredPlaybackState>, next?: SharedQueue | null) => {
      if (next) {
        this.#shared = next;
      }
      this.#state = {
        ...state,
        positionMs: position,
        anchorAt: now,
        ...changes,
        ...(next ? { queue: next.wire } : {}),
      };
    };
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
        const { shared: next, ended } = nextSharedQueue(shared, {
          repeat: state.repeat,
          shuffle: state.shuffled,
          resolve,
        });
        at(
          {
            positionMs: 0,
            playing: state.playing && !ended,
            repeat: state.repeat === "one" ? "all" : state.repeat,
          },
          next,
        );
        return;
      }
      case "previous": {
        const previous =
          position > 3_000 && command.restart !== false
            ? null
            : previousSharedQueue(shared, {
                repeat: state.repeat,
                resolve,
              });
        at(
          {
            positionMs: 0,
            repeat: previous && state.repeat === "one" ? "all" : state.repeat,
          },
          previous,
        );
        return;
      }
      case "skipToEntry": {
        const next = skipSharedQueue(shared, command.entryId);
        if (next) {
          at(
            {
              positionMs: 0,
              playing: true,
              repeat: state.repeat === "one" ? "all" : state.repeat,
            },
            next,
          );
        }
        return;
      }
      case "setRepeat":
        at({
          repeat: command.repeat,
        });
        return;
      case "setShuffle":
        at(
          {
            shuffled: command.shuffled,
          },
          editSharedQueue(shared, {
            type: "shuffle",
            on: command.shuffled,
          }),
        );
        return;
      case "enqueue":
        at(
          {},
          editSharedQueue(shared, {
            type: "enqueue",
            trackIds: command.trackIds,
            next: command.next,
          }),
        );
        return;
      case "removeEntries": {
        const result = removeFromSharedQueue(shared, command.entryIds);
        at(result?.currentRemoved ? { positionMs: 0 } : {}, result?.shared);
        return;
      }
      case "moveEntry":
        at(
          {},
          editSharedQueue(shared, {
            type: "move",
            entryId: command.entryId,
            to: command.to,
          }),
        );
        return;
      case "clearQueue":
        at(
          {},
          editSharedQueue(shared, {
            type: "clear",
          }),
        );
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
      generation: this.#generation,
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

/** Current page's connection to the preview hub, delivering messages like a WebSocket. */
class PageConnection implements HubConnection {
  readonly id = "preview-page";
  deviceId: DeviceId | null = null;
  focusedAt = 0;
  readonly #receive: (message: PlaybackServerMessage) => void;

  constructor(receive: (message: PlaybackServerMessage) => void) {
    this.#receive = receive;
  }

  send(message: PlaybackServerMessage): void {
    // Round-trip through JSON like a WebSocket so no state is shared by reference.
    const copy = JSON.parse(JSON.stringify(message)) as PlaybackServerMessage;
    queueMicrotask(() => this.#receive(copy));
  }

  remember(deviceId: DeviceId | null, focusedAt: number): void {
    this.deviceId = deviceId;
    this.focusedAt = focusedAt;
  }
}

/** Interval between the changes of a scenario in which another device changes the account. */
const ELSEWHERE_MS = 10_000;

/**
 * In-page playback hub populated with the preview scenario's simulated devices. Runs the API's
 * `PlaybackHub` state machine so the page behaves as it would against a real server.
 */
export class FixturePlaybackLink implements PlaybackLink {
  readonly #handlers: PlaybackConnectHandlers;
  readonly #devices: readonly PreviewDevice[];
  readonly #playback: PreviewPlayback | null;
  readonly #online: boolean;
  readonly #elsewhere: (() => Promise<void>) | null;
  #elsewhereTimer: ReturnType<typeof setInterval> | undefined;
  #hub: PlaybackHub | null = null;
  #page: PageConnection | null = null;
  #connections: HubConnection[] = [];
  #session: PlaybackSession = EMPTY_SESSION;
  readonly #resolve: ContextResolver;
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
      resolve: ContextResolver;
      /** Changes the account every now and then, as another device would. */
      elsewhere?: (() => Promise<void>) | null;
    },
  ) {
    this.#elsewhere = scenario.elsewhere ?? null;
    this.#resolve = scenario.resolve;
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
      // Preview mode does not schedule disconnect or dormancy timers.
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
          ? {
              ...self,
              name: self.name,
            }
          : {
              deviceId: device.deviceId,
              name: device.name,
              kind: device.kind,
              canPlay: device.canPlay ?? true,
              volume: device.volume ?? null,
            };
      const simulated = new SimulatedDevice(
        `preview-device-${String(index)}`,
        info,
        () => hub,
        this.#resolve,
      );
      this.#connections.push(simulated);
      simulated.connect();
      if (this.#playback && this.#playback.deviceIndex === index) {
        simulated.play(this.#playback.state);
      }
    }
    hub.message(page, {
      type: "hello",
      device: self,
    });
    if (this.#elsewhere) {
      const change = this.#elsewhere;
      this.#elsewhereTimer = setInterval(() => {
        void change().then(() => hub.notice({ type: "account" }));
      }, ELSEWHERE_MS);
    }
  }

  stop(): void {
    clearInterval(this.#elsewhereTimer);
    this.#connections = [];
    this.#hub = null;
    this.#page = null;
    this.#handlers.onConnection("disconnected");
  }

  reportState(state: PlaybackState, started?: string): void {
    this.#send({
      type: "state",
      generation: this.#hub?.overview().session.generation ?? 0,
      state,
      claim: false,
      ...(started ? { started } : {}),
    });
  }

  command(command: PlaybackCommand): Promise<Awaited<ReturnType<PlaybackLink["command"]>>> {
    if (!this.#page) {
      return Promise.resolve("offline");
    }
    const commandId = String(++this.#commandId);
    return new Promise((resolve) => {
      this.#pending.set(commandId, resolve);
      this.#send({
        type: "command",
        commandId,
        command,
      });
    });
  }

  transfer(deviceId: DeviceId, play?: boolean, revision?: number): void {
    this.#send({
      type: "transfer",
      deviceId,
      ...(play === undefined ? {} : { play }),
      ...(revision === undefined ? {} : { revision }),
    });
  }

  updateDevice(change: { name?: string; volume?: number }): void {
    this.#send({
      type: "device",
      ...change,
    });
  }

  focus(): void {
    this.#send({
      type: "focus",
    });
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
      case "library":
      case "jobs":
      case "account":
        this.#handlers.onNotice(message);
        return;
      case "result":
        this.#pending.get(message.commandId)?.(message.error);
        this.#pending.delete(message.commandId);
        return;
    }
  }
}
