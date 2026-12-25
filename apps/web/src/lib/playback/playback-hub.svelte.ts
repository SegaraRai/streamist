import type {
  DeviceId,
  PlaybackCommand,
  PlaybackDevice,
  PlaybackSession,
  PlaybackState,
} from "@streamist/core";

import type {
  PlaybackConnectHandlers,
  PlaybackConnectionState,
  PlaybackLink,
} from "#lib/playback/playback-connect.ts";

/**
 * Where this page's playback controls act. `local`: this page or its app plays, or no device does.
 * `tab`: another page of this device plays. `remote`: another device plays.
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
  connection = $state<PlaybackConnectionState>("disconnected");
  /** The connection to the account's other devices, for the user to see. */
  accountConnection = $state<PlaybackConnectionState>("disconnected");
  /** The account's connected devices, this one included. */
  devices = $state.raw<PlaybackDevice[]>([]);
  session = $state.raw<PlaybackSession | null>(null);

  readonly #events: PlaybackHubEvents;
  /** The other device that played when the page was read, until this page hears from the hub. */
  #rendered = $state.raw<PlaybackDevice | null>(null);
  #connectionId = $state<string | null>(null);
  /** The connection before this one, or the one that was lost. */
  #previousConnectionId: string | null = null;
  #deviceId: DeviceId | null = null;
  #link: PlaybackLink | null = null;

  constructor(events: PlaybackHubEvents) {
    this.#events = events;
  }

  /**
   * Shows the device that played when the page was read, unless this is it. The page came from a
   * server that reached the hub, so it is about to connect.
   */
  seed(device: PlaybackDevice | null, ownDeviceId: string | null): void {
    this.#rendered = device?.deviceId === ownDeviceId ? null : device;
    this.connection = "connecting";
    this.accountConnection = "connecting";
  }

  /** This device, once the page has connected. */
  get deviceId(): DeviceId | null {
    return this.#deviceId;
  }

  get linked(): boolean {
    return this.#link !== null;
  }

  get target(): PlaybackTarget {
    if (this.#rendered) {
      return "remote";
    }
    const session = this.session;
    if (
      this.connection !== "connected" ||
      !session?.activeConnectionId ||
      session.activeConnectionId === this.#connectionId ||
      session.activeConnectionId === this.#link?.hostConnectionId
    ) {
      return "local";
    }
    return session.activeDeviceId === this.#deviceId ? "tab" : "remote";
  }

  /** The device that plays, when it is not this page. */
  get remoteDevice(): PlaybackDevice | null {
    if (this.#rendered) {
      return this.#rendered;
    }
    if (this.target === "local") {
      return null;
    }
    return this.devices.find(({ deviceId }) => deviceId === this.session?.activeDeviceId) ?? null;
  }

  /** Whether this page is the account's player. */
  get isPlayer(): boolean {
    return this.#connectionId !== null && this.session?.activeConnectionId === this.#connectionId;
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
        this.connection = state;
        this.accountConnection = account;
        this.#previousConnectionId = this.#connectionId ?? this.#previousConnectionId;
        this.#connectionId = this.#link?.connectionId ?? null;
        if (state === "disconnected") {
          this.#rendered = null;
        }
        if (state !== "connected") {
          events.onChange();
        }
      },
      onDevices: (devices) => {
        this.devices = devices;
        events.onDevicesChanged();
      },
      onSession: (session) => {
        this.session = session;
        this.#rendered = null;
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
    this.#connectionId = null;
    this.#previousConnectionId = null;
    this.#rendered = null;
    this.session = null;
    this.devices = [];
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
