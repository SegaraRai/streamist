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
 * Target of this page's playback controls:
 * - `local`: this page or its host owns playback, no device is active, or the active device is
 *   paused and `dormant`.
 * - `tab`: another page on this same device owns playback.
 * - `remote`: another device owns playback.
 */
export type PlaybackTarget = "local" | "tab" | "remote";

/** Callbacks invoked by `PlaybackHub` in response to hub messages and state changes. */
export type PlaybackHubEvents = Pick<
  PlaybackConnectHandlers,
  "device" | "onActivate" | "onDeactivate" | "onCommand" | "onLibrary" | "onJobs"
> & {
  /** Called when connection, devices, or session changes (playback target may have changed). */
  onChange(): void;
  onDevicesChanged(): void;
};

/** Client view of the account's playback hub: connected devices, active session, and ownership. */
export class PlaybackHub {
  readonly #connection: Cell<PlaybackConnectionState>;
  readonly #accountConnection: Cell<PlaybackConnectionState>;
  readonly #devices: Cell<PlaybackDevice[]>;
  readonly #session: Cell<PlaybackSession | null>;
  readonly #events: PlaybackHubEvents;
  /** SSR-seeded remote active device, displayed until the live hub session arrives. */
  readonly #rendered: Cell<PlaybackDevice | null>;
  readonly #connectionId: Cell<string | null>;
  /** Connection ID from the previous session before disconnect/reconnect. */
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

  /** Upstream hub connection state exposed in UI status indicators. */
  get accountConnection(): PlaybackConnectionState {
    return this.#accountConnection.value;
  }

  /** All connected devices for this account, including the current device. */
  get devices(): PlaybackDevice[] {
    return this.#devices.value;
  }

  get session(): PlaybackSession | null {
    return this.#session.value;
  }

  /**
   * Seeds the initial SSR-rendered active device (unless it is this device) and sets connection
   * state to `"connecting"` until the live hub connects.
   */
  seed(device: PlaybackDevice | null, ownDeviceId: string | null): void {
    this.#rendered.value = device?.deviceId === ownDeviceId ? null : device;
    this.#connection.value = "connecting";
    this.#accountConnection.value = "connecting";
  }

  /** This device's ID, populated once `connect()` has been called. */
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

  /** Active playback device when another tab or remote device owns playback, else null. */
  get remoteDevice(): PlaybackDevice | null {
    if (this.#rendered.value) {
      return this.#rendered.value;
    }
    if (this.target === "local") {
      return null;
    }
    return this.devices.find(({ deviceId }) => deviceId === this.session?.activeDeviceId) ?? null;
  }

  /** Returns true if this connection currently owns playback on the hub. */
  get isPlayer(): boolean {
    return (
      this.#connectionId.value !== null &&
      this.session?.activeConnectionId === this.#connectionId.value
    );
  }

  /**
   * Returns true if the hub session still lists this page's previous (disconnected) connection ID
   * as active, meaning no other device took over or the hub has not yet detected the disconnect.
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

  /** Returns the current hub timestamp (ms), falling back to local `Date.now()` while unlinked. */
  serverNow(): number {
    return this.#link?.serverNow() ?? Date.now();
  }

  /** Sends a playback command to the active device and resolves with any error or null. */
  command(command: PlaybackCommand): ReturnType<PlaybackLink["command"]> {
    return this.#link?.command(command) ?? Promise.resolve(null);
  }

  /** Transfers playback to `deviceId`, preserving play/pause state unless `play` is specified. */
  transfer(deviceId: DeviceId, play?: boolean): void {
    this.#link?.transfer(deviceId, play);
  }

  /**
   * Requests playback ownership for this device conditional on the current session revision.
   * If another device updates the session first, the claim is ignored and the new session applies.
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
