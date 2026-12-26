import type {
  PlaybackCommand,
  PlaybackDevice,
  PlaybackSession,
  PlaybackState,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { Cell, NewCell } from "./cell.ts";
import type { PlaybackConnectHandlers, PlaybackConnectionState, PlaybackLink } from "./connect.ts";

/**
 * Where this page's playback controls act.
 * - `local`: this page or its app plays, or no device does, or the one
 *   that did was left paused and is `dormant`.
 * - `tab`: another page of this device plays.
 * - `remote`: another device plays.
 */
export type PlaybackTarget = "local" | "tab" | "remote";

/** What the page's player does when the hub speaks to it. */
export type PlaybackHubEvents = Pick<
  PlaybackConnectHandlers,
  "device" | "onActivate" | "onDeactivate" | "onCommand" | "onLibrary" | "onJobs"
> & {
  /** The connection, the devices or the session changed: the target may have moved. */
  onChange(): void;
  onDevicesChanged(): void;
};

/** This page's view of the account's playback hub: the devices, the session and who plays. */
export class PlaybackHub {
  readonly #connection: Cell<PlaybackConnectionState>;
  readonly #accountConnection: Cell<PlaybackConnectionState>;
  readonly #devices: Cell<PlaybackDevice[]>;
  readonly #session: Cell<PlaybackSession | null>;
  readonly #events: PlaybackHubEvents;
  /** The other device that played when the page was read, until this page hears from the hub. */
  readonly #rendered: Cell<PlaybackDevice | null>;
  readonly #connectionId: Cell<string | null>;
  /** The connection before this one, or the one that was lost. */
  #previousConnectionId: string | null = null;
  #deviceId: DeviceId | null = null;
  #link: PlaybackLink | null = null;

  constructor(events: PlaybackHubEvents, cell: NewCell) {
    this.#events = events;
    this.#connection = cell<PlaybackConnectionState>("disconnected");
    this.#accountConnection = cell<PlaybackConnectionState>("disconnected");
    this.#devices = cell<PlaybackDevice[]>([]);
    this.#session = cell<PlaybackSession | null>(null);
    this.#rendered = cell<PlaybackDevice | null>(null);
    this.#connectionId = cell<string | null>(null);
  }

  get connection(): PlaybackConnectionState {
    return this.#connection.value;
  }

  /** The connection to the account's other devices, for the user to see. */
  get accountConnection(): PlaybackConnectionState {
    return this.#accountConnection.value;
  }

  /** The account's connected devices, this one included. */
  get devices(): PlaybackDevice[] {
    return this.#devices.value;
  }

  get session(): PlaybackSession | null {
    return this.#session.value;
  }

  /**
   * Shows the device that played when the page was read, unless this is it. The page came from a
   * server that reached the hub, so it is about to connect.
   */
  seed(device: PlaybackDevice | null, ownDeviceId: string | null): void {
    this.#rendered.value = device?.deviceId === ownDeviceId ? null : device;
    this.#connection.value = "connecting";
    this.#accountConnection.value = "connecting";
  }

  /** This device, once the page has connected. */
  get deviceId(): DeviceId | null {
    return this.#deviceId;
  }

  get linked(): boolean {
    return this.#link !== null;
  }

  get target(): PlaybackTarget {
    if (this.#rendered.value) {
      return "remote";
    }
    const session = this.session;
    if (
      this.connection !== "connected" ||
      !session?.activeConnectionId ||
      session.dormant ||
      session.activeConnectionId === this.#connectionId.value ||
      session.activeConnectionId === this.#link?.hostConnectionId
    ) {
      return "local";
    }
    return session.activeDeviceId === this.#deviceId ? "tab" : "remote";
  }

  /** The device that plays, when it is not this page. */
  get remoteDevice(): PlaybackDevice | null {
    if (this.#rendered.value) {
      return this.#rendered.value;
    }
    if (this.target === "local") {
      return null;
    }
    return this.devices.find(({ deviceId }) => deviceId === this.session?.activeDeviceId) ?? null;
  }

  /** Whether this page is the account's player. */
  get isPlayer(): boolean {
    return (
      this.#connectionId.value !== null &&
      this.session?.activeConnectionId === this.#connectionId.value
    );
  }

  /**
   * Whether the session, as far as this page knows, still has the connection it lost as the
   * player: nobody else has played since, or the hub has not noticed the loss.
   */
  get wasPlayer(): boolean {
    return (
      this.#previousConnectionId !== null &&
      this.session?.activeConnectionId === this.#previousConnectionId
    );
  }

  async connect(
    deviceId: DeviceId,
    openLink: (handlers: PlaybackConnectHandlers) => PlaybackLink | Promise<PlaybackLink>,
  ): Promise<void> {
    if (this.#link) {
      return;
    }
    this.#deviceId = deviceId;
    const events = this.#events;
    const link = await openLink({
      device: () => events.device(),
      onConnection: (state, account = state) => {
        this.#connection.value = state;
        this.#accountConnection.value = account;
        this.#previousConnectionId = this.#connectionId.value ?? this.#previousConnectionId;
        this.#connectionId.value = this.#link?.connectionId ?? null;
        if (state === "disconnected") {
          this.#rendered.value = null;
        }
        if (state !== "connected") {
          events.onChange();
        }
      },
      onDevices: (devices) => {
        this.#devices.value = devices;
        events.onDevicesChanged();
      },
      onSession: (session) => {
        this.#session.value = session;
        this.#rendered.value = null;
        events.onChange();
      },
      onActivate: (session, command) => events.onActivate(session, command),
      onDeactivate: () => events.onDeactivate(),
      onCommand: (command) => events.onCommand(command),
      onLibrary: (revision) => events.onLibrary(revision),
      onJobs: () => events.onJobs(),
    });
    this.#link = link;
    link.start();
  }

  disconnect(): void {
    this.#link?.stop();
    this.#link = null;
    this.#connectionId.value = null;
    this.#previousConnectionId = null;
    this.#rendered.value = null;
    this.#session.value = null;
    this.#devices.value = [];
    this.#events.onChange();
  }

  /** The hub's clock now, or this device's while the page has no link. */
  serverNow(): number {
    return this.#link?.serverNow() ?? Date.now();
  }

  /** Sends a command to the device that plays. Resolves with why it failed, if it did. */
  command(command: PlaybackCommand): ReturnType<PlaybackLink["command"]> {
    return this.#link?.command(command) ?? Promise.resolve(null);
  }

  /** It goes on as it is there, playing or paused, unless `play` says which. */
  transfer(deviceId: DeviceId, play?: boolean): void {
    this.#link?.transfer(deviceId, play);
  }

  /**
   * Asks for this page to be the player, for what the session says now. If another device is
   * faster, nothing comes of it, and the session that arrives instead is to be judged anew.
   */
  claim(): void {
    if (this.#deviceId && this.session) {
      this.#link?.transfer(this.#deviceId, undefined, this.session.revision);
    }
  }

  updateDevice(change: { name?: string; volume?: number }): void {
    this.#link?.updateDevice(change);
  }

  reportState(state: PlaybackState, started?: string): void {
    this.#link?.reportState(state, started);
  }
}
