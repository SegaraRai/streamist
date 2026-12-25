import type { PlaybackBackend } from "@streamist/client/playback-backend";
import type { DeviceId, PlaybackCommand, PlaybackQueueWire, PlaybackState } from "@streamist/core";
import type { PlaybackFailure } from "@streamist/player";
import type {
  PlaybackConnectHandlers,
  PlaybackLink,
  PlaybackWakeups,
} from "@streamist/player/connect";

import { pageWakeups } from "#lib/playback/page-wakeups.ts";

import {
  HOST_CONNECTION_ID,
  type HostMessage,
  type OpenMessage,
  type PageMessage,
  type RestartedMessage,
} from "./protocol.ts";

/** How the page reaches the player in the app's host. */
export interface PlaybackHostBridge {
  send(message: PageMessage): Promise<void>;
  /** Resolves with the function that stops, once nothing is missed any more. */
  listen(handler: (message: HostMessage | RestartedMessage) => void): Promise<() => void>;
}

/** What the page has to tell and to take over. */
export interface HostLinkPage {
  /** What the page opens the host's player with, as it stands now. */
  opening(): OpenMessage;
  handlers: PlaybackConnectHandlers;
  onVolume(volume: number): void;
  onFailure(failure: PlaybackFailure): void;
}

/** How long to wait for the host to send the history: the user may be signing out. */
const HISTORY_TIMEOUT_MILLIS = 15_000;

/**
 * The page's link to the player in the app's host. To the page it is a hub like the account's,
 * where the host is the device that plays, or passes on what another one does.
 */
export class HostLink implements PlaybackLink {
  readonly connectionId = "page";
  readonly hostConnectionId = HOST_CONNECTION_ID;

  readonly #bridge: PlaybackHostBridge;
  readonly #page: HostLinkPage;
  readonly #wakeups: PlaybackWakeups;
  #scope: Pick<OpenMessage, "account" | "profile"> | null = null;
  /** The queue that the host sent last, which it does not repeat. */
  #queue: PlaybackQueueWire | null = null;
  #stop: (() => void)[] = [];
  #stopped = false;
  #historyId = 0;
  readonly #waiting = new Map<number, () => void>();

  constructor(
    bridge: PlaybackHostBridge,
    page: HostLinkPage,
    wakeups: PlaybackWakeups = pageWakeups,
  ) {
    this.#bridge = bridge;
    this.#page = page;
    this.#wakeups = wakeups;
  }

  /** The host tells all times on this device's clock. */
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

  // The page never plays.
  reportState(_state: PlaybackState, _started?: string): void {}

  /** The host says itself what went wrong. */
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

  /** The volume went there already; see `setVolume`. */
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

  /** Has the host send what it played, once it ended the play under way with `finish`. */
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

  /** What was not said before the host knew of this page is in the opening. */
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

/** The audio of a page whose player runs in the app's host: it only has a volume. */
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
