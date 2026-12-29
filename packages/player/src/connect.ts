import type { ApiTransport } from "@streamist/client/api-transport";
import {
  PlaybackServerMessageSchema,
  type ChangeNotice,
  type PlaybackClientMessage,
  type PlaybackCommand,
  type PlaybackCommandError,
  type PlaybackDevice,
  type PlaybackDeviceInfo,
  type PlaybackSession,
  type PlaybackState,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

const PING_MILLIS = 30_000;
const PONG_TIMEOUT_MILLIS = 10_000;
const COMMAND_TIMEOUT_MILLIS = 10_000;

/** Subscribes to lifecycle triggers that prompt immediate reconnection or focus notification. */
export interface PlaybackWakeups {
  /** Registers callbacks and returns an unsubscribe function. */
  (link: { reconnect: () => void; focus: () => void }): () => void;
}

export type PlaybackConnectionState = "disconnected" | "connecting" | "connected";

export interface PlaybackConnectHandlers {
  /** Returns device metadata sent in the `hello` handshake on every connection. */
  device(): PlaybackDeviceInfo;
  /**
   * Reports connection state changes. When connected via a native host proxy, `account` carries
   * the host's upstream hub connection state separately from the local link state.
   */
  onConnection(state: PlaybackConnectionState, account?: PlaybackConnectionState): void;
  onDevices(devices: PlaybackDevice[]): void;
  onSession(session: PlaybackSession): void;
  /** Activates playback on this connection from `session` state, then runs `command` if present. */
  onActivate(session: PlaybackSession, command: PlaybackCommand | null): void;
  onDeactivate(): void;
  onCommand(command: PlaybackCommand): void;
  /** Tells what changed on the server. After a reconnect, everything may have. */
  onNotice(notice: ClientNotice): void;
}

/** A `ChangeNotice`, whose library `revision` is null when changes may have been missed. */
export type ClientNotice =
  | Exclude<ChangeNotice, { type: "library" }>
  | {
      readonly type: "library";
      readonly revision: number | null;
    };

/** Interface between the player and the account's playback hub (or native host proxy). */
export interface PlaybackLink {
  readonly connectionId: string | null;
  /** Connection ID of the native host playing on behalf of this page, if any. */
  readonly hostConnectionId?: string;
  /** Current timestamp on the hub's clock (ms). */
  serverNow(): number;
  start(): void;
  stop(): void;
  reportState(state: PlaybackState, started?: string): void;
  command(command: PlaybackCommand): Promise<PlaybackCommandError | "offline" | null>;
  /** Requests playback transfer to `deviceId`, optionally conditioned on session `revision`. */
  transfer(deviceId: DeviceId, play?: boolean, revision?: number): void;
  updateDevice(change: { name?: string; volume?: number }): void;
  focus(): void;
}

/**
 * WebSocket connection to the account's playback hub. Reconnects automatically with exponential
 * backoff; while disconnected, the player continues operating locally.
 */
export class PlaybackConnect implements PlaybackLink {
  readonly #api: ApiTransport;
  readonly #handlers: PlaybackConnectHandlers;
  #socket: WebSocket | null = null;
  #connectionId: string | null = null;
  #previousConnectionId: string | null = null;
  #session: PlaybackSession | null = null;
  /** Estimated clock offset: hub time minus local time (ms). */
  #clockOffset = 0;
  #attempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #pongTimer: ReturnType<typeof setTimeout> | null = null;
  #commandId = 0;
  readonly #pending = new Map<
    string,
    {
      resolve: (error: PlaybackCommandError | "offline" | null) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  #closed = false;
  /** Tracks whether a `welcome` message was already received so later welcomes trigger resync. */
  #welcomed = false;
  readonly #wakeups: PlaybackWakeups;
  #stopWakeups: (() => void) | null = null;

  constructor(api: ApiTransport, handlers: PlaybackConnectHandlers, wakeups: PlaybackWakeups) {
    this.#api = api;
    this.#handlers = handlers;
    this.#wakeups = wakeups;
  }

  get connectionId(): string | null {
    return this.#connectionId;
  }

  get session(): PlaybackSession | null {
    return this.#session;
  }

  /** Converts a hub timestamp (ms) to the local clock. */
  localTime(serverTime: number): number {
    return serverTime - this.#clockOffset;
  }

  /** Returns the current time on the hub's clock (ms). */
  serverNow(): number {
    return Date.now() + this.#clockOffset;
  }

  start(): void {
    this.#stopWakeups = this.#wakeups({
      reconnect: () => this.#reconnectSoon(),
      focus: () => this.focus(),
    });
    void this.#connect();
  }

  stop(): void {
    this.#closed = true;
    this.#stopWakeups?.();
    this.#clearTimers();
    this.#socket?.close(1000, "Signed out");
    this.#socket = null;
    this.#settleAll("offline");
    this.#handlers.onConnection("disconnected");
  }

  /** Reports this player's current state, tagged with the active session generation. */
  reportState(state: PlaybackState, started?: string): void {
    this.#send({
      type: "state",
      state,
      generation: this.#session?.generation ?? 0,
      ...(started ? { started } : {}),
    });
  }

  /** Sends a command to the active playback device and resolves with the hub's error or null. */
  command(command: PlaybackCommand): Promise<PlaybackCommandError | "offline" | null> {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      return Promise.resolve("offline");
    }
    const commandId = String(++this.#commandId);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(commandId);
        resolve("offline");
      }, COMMAND_TIMEOUT_MILLIS);
      this.#pending.set(commandId, { resolve, timer });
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

  async #connect(): Promise<void> {
    if (this.#closed || this.#socket) {
      return;
    }
    this.#handlers.onConnection("connecting");
    let url: string;
    try {
      const response = await this.#api.request("/playback/tickets", {
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as { data?: { url?: string } } | null;
      if (!response.ok || !body?.data?.url) {
        throw new Error("No playback ticket");
      }
      url = body.data.url;
    } catch {
      if (!this.#closed) {
        this.#handlers.onConnection("disconnected");
      }
      this.#scheduleReconnect();
      return;
    }
    if (this.#closed || this.#socket) {
      return;
    }
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("open", () => {
      this.#send({
        type: "hello",
        device: this.#handlers.device(),
        ...(this.#previousConnectionId ? { previousConnectionId: this.#previousConnectionId } : {}),
      });
      this.#pingTimer = setInterval(() => this.#ping(), PING_MILLIS);
    });
    socket.addEventListener("message", (event) => {
      if (this.#socket === socket) {
        this.#receive(event.data);
      }
    });
    socket.addEventListener("close", () => {
      if (this.#socket === socket) {
        this.#dropped();
      }
    });
    socket.addEventListener("error", () => socket.close());
  }

  #receive(data: unknown): void {
    if (data === "pong") {
      if (this.#pongTimer) {
        clearTimeout(this.#pongTimer);
        this.#pongTimer = null;
      }
      return;
    }
    let candidate: unknown;
    try {
      candidate = JSON.parse(String(data));
    } catch {
      return;
    }
    const parsed = PlaybackServerMessageSchema.safeParse(candidate);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case "welcome": {
        this.#attempt = 0;
        this.#connectionId = message.connectionId;
        this.#previousConnectionId = message.connectionId;
        this.#clockOffset = message.serverTime - Date.now();
        this.#session = message.session;
        this.#handlers.onConnection("connected");
        this.#handlers.onDevices(message.devices);
        this.#handlers.onSession(message.session);
        if (this.#welcomed) {
          this.#handlers.onNotice({ type: "library", revision: null });
          this.#handlers.onNotice({ type: "jobs" });
          this.#handlers.onNotice({ type: "account" });
        }
        this.#welcomed = true;
        return;
      }
      case "library":
      case "jobs":
      case "account":
        this.#handlers.onNotice(message);
        return;
      case "devices":
        this.#handlers.onDevices(message.devices);
        return;
      case "session":
        if (this.#session && message.session.revision < this.#session.revision) {
          return;
        }
        this.#session = message.session;
        this.#handlers.onSession(message.session);
        return;
      case "activate": {
        this.#session = message.session;
        this.#handlers.onSession(message.session);
        this.#handlers.onActivate(message.session, message.command);
        return;
      }
      case "deactivate":
        this.#handlers.onDeactivate();
        return;
      case "command":
        this.#handlers.onCommand(message.command);
        return;
      case "result": {
        const pending = this.#pending.get(message.commandId);
        if (pending) {
          clearTimeout(pending.timer);
          this.#pending.delete(message.commandId);
          pending.resolve(message.error);
        }
        return;
      }
    }
  }

  #send(message: PlaybackClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  #ping(): void {
    if (this.#socket?.readyState !== WebSocket.OPEN || this.#pongTimer) {
      return;
    }
    this.#socket.send("ping");
    // Close sockets that fail to respond to ping so reconnection starts promptly.
    this.#pongTimer = setTimeout(() => this.#socket?.close(), PONG_TIMEOUT_MILLIS);
  }

  #dropped(): void {
    this.#socket = null;
    this.#connectionId = null;
    this.#clearTimers();
    this.#settleAll("offline");
    this.#handlers.onConnection("disconnected");
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#reconnectTimer) {
      return;
    }
    const delay = Math.min(30_000, 1_000 * 2 ** this.#attempt++) * (0.5 + Math.random() / 2);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.#connect();
    }, delay);
  }

  #reconnectSoon(): void {
    if (this.#closed || this.#socket) {
      return;
    }
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#attempt = 0;
    void this.#connect();
  }

  #settleAll(error: "offline"): void {
    for (const [commandId, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.resolve(error);
      this.#pending.delete(commandId);
    }
  }

  #clearTimers(): void {
    if (this.#pingTimer) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
    if (this.#pongTimer) {
      clearTimeout(this.#pongTimer);
      this.#pongTimer = null;
    }
  }
}
