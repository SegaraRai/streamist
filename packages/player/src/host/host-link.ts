import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { PlaybackCommand, PlaybackQueueWire, PlaybackState } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { PlaybackConnectHandlers, PlaybackLink, PlaybackWakeups } from "../connect.ts";
import type { PlaybackFailure } from "../environment.ts";
import {
  HOST_CONNECTION_ID,
  type HostMessage,
  type OpenMessage,
  type PageMessage,
  type RestartedMessage,
} from "./protocol.ts";

export type { HostSettings } from "./protocol.ts";

/** IPC bridge from a webview page to the native host player. */
export interface PlaybackHostBridge {
  send(message: PageMessage): Promise<void>;
  /** Subscribes to host messages and resolves with an unsubscribe function once listening. */
  listen(handler: (message: HostMessage | RestartedMessage) => void): Promise<() => void>;
}

/** Callbacks and initial state supplied by the page to `HostLink`. */
export interface HostLinkPage {
  /** Builds the current `OpenMessage` describing the page's scope, settings, and network. */
  opening(): OpenMessage;
  handlers: PlaybackConnectHandlers;
  onVolume(volume: number): void;
  onFailure(failure: PlaybackFailure): void;
}

/** Timeout (ms) when waiting for the host to flush play history (e.g. during sign-out). */
const HISTORY_TIMEOUT_MILLIS = 15_000;

/**
 * Page-side `PlaybackLink` backed by the native host player. Presents the host as a hub-like
 * link where the host either plays audio locally or proxies a remote device.
 */
export class HostLink implements PlaybackLink {
  readonly connectionId = "page";
  readonly hostConnectionId = HOST_CONNECTION_ID;

  readonly #bridge: PlaybackHostBridge;
  readonly #page: HostLinkPage;
  readonly #wakeups: PlaybackWakeups;
  #scope: Pick<OpenMessage, "account" | "profile"> | null = null;
  /** Last queue wire payload received from the host (omitted in subsequent unchanged updates). */
  #queue: PlaybackQueueWire | null = null;
  #stop: (() => void)[] = [];
  #stopped = false;
  #historyId = 0;
  readonly #waiting = new Map<number, () => void>();

  constructor(bridge: PlaybackHostBridge, page: HostLinkPage, wakeups: PlaybackWakeups) {
    this.#bridge = bridge;
    this.#page = page;
    this.#wakeups = wakeups;
  }

  /** All timestamps from the host are already adjusted to this device's local clock. */
  serverNow(): number {
    return Date.now();
  }

  start(): void {
    this.#page.handlers.onConnection("connecting");
    void this.#open();
  }

  async #open(): Promise<void> {
    const unlisten = await this.#bridge.listen((message) => this.#receive(message));
    if (this.#stopped) {
      unlisten();
      return;
    }
    this.#stop.push(
      unlisten,
      this.#wakeups({
        reconnect: () => this.networkChanged(),
        focus: () => this.focus(),
      }),
    );
    this.#introduce();
  }

  #introduce(): void {
    const opening = this.#page.opening();
    this.#scope = opening;
    this.#queue = null;
    this.#send(opening);
  }

  stop(): void {
    this.#stopped = true;
    for (const stop of this.#stop.splice(0)) {
      stop();
    }
    this.#send({
      type: "close",
    });
    this.#scope = null;
    this.#page.handlers.onConnection("disconnected");
  }

  // No-op: the page never owns audio playback directly.
  reportState(_state: PlaybackState, _started?: string): void {}

  /** Forwards a command to the host; failures are reported asynchronously via `failure` messages. */
  command(command: PlaybackCommand): Promise<null> {
    this.#send({
      type: "command",
      command,
    });
    return Promise.resolve(null);
  }

  transfer(deviceId: DeviceId, play?: boolean): void {
    this.#send({
      type: "transfer",
      deviceId,
      ...(play === undefined ? {} : { play }),
    });
  }

  /** Forwards device renames; volume changes are sent directly via `setVolume`. */
  updateDevice({ name }: { name?: string; volume?: number }): void {
    if (name !== undefined) {
      this.#send({
        type: "rename",
        name,
      });
    }
  }

  focus(): void {
    this.#send({
      type: "focus",
    });
  }

  setVolume(volume: number): void {
    this.#send({
      type: "volume",
      volume,
    });
  }

  settingsChanged(): void {
    this.#send({
      type: "settings",
      settings: this.#page.opening().settings,
    });
  }

  networkChanged(): void {
    this.#send({
      type: "network",
      network: this.#page.opening().network,
    });
  }

  artworkReady(id: string, url: string): void {
    this.#send({
      type: "artwork",
      id,
      url,
    });
  }

  /** Requests the host to upload play history, optionally ending the active play first. */
  sendHistory(finish: boolean): Promise<void> {
    if (!this.#scope) {
      return Promise.resolve();
    }
    const id = ++this.#historyId;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(done, HISTORY_TIMEOUT_MILLIS);
      this.#waiting.set(id, done);
      this.#send({
        type: "history",
        id,
        finish,
      });
    });
  }

  /** Sends a message once `#scope` is open; earlier state is carried in the `open` message. */
  #send(message: PageMessage): void {
    if (this.#scope) {
      void this.#bridge.send(message).catch((error: unknown) => {
        console.error("The player of the app could not be reached", error);
      });
    }
  }

  #receive(message: HostMessage | RestartedMessage): void {
    if (message.type === "restarted") {
      this.#introduce();
      return;
    }
    if (message.account !== this.#scope?.account || message.profile !== this.#scope.profile) {
      return;
    }
    const { handlers } = this.#page;
    switch (message.type) {
      case "view": {
        const { connection, devices, session } = message;
        if (!session) {
          handlers.onConnection("connecting", connection);
          return;
        }
        const queue = session.state?.queue ?? this.#queue;
        this.#queue = queue;
        handlers.onConnection("connected", connection);
        handlers.onDevices(devices);
        handlers.onSession({
          ...session,
          state: session.state && queue ? { ...session.state, queue } : null,
        });
        return;
      }
      case "volume":
        this.#page.onVolume(message.volume);
        return;
      case "library":
        handlers.onLibrary(message.revision);
        return;
      case "jobs":
        handlers.onJobs();
        return;
      case "failure":
        this.#page.onFailure(message.failure);
        return;
      case "done":
        this.#waiting.get(message.id)?.();
    }
  }
}

/** Stub `PlaybackBackend` for a page delegated to the host player; only forwards volume changes. */
export function hostedBackend(setVolume: (volume: number) => void): PlaybackBackend {
  const nothing = () => Promise.resolve();
  return {
    kind: "native",
    source: null,
    positionSeconds: 0,
    paused: true,
    requested: 0,
    requestedDevice: null,
    offerOutputs: nothing,
    load: nothing,
    setNext: nothing,
    prefetch: nothing,
    updateMetadata: nothing,
    play: nothing,
    pause: nothing,
    seek: nothing,
    setVolume: (volume) => {
      setVolume(volume);
      return Promise.resolve();
    },
    forwardControls: nothing,
    clear: nothing,
    addEventListener: () => {},
    dispose: nothing,
  };
}
