import { PlaybackMessageSchema, type PlaybackMessage, type PlaybackState } from "@streamist/core";

export type PlaybackRole = "host" | "participant";
export type PlaybackConnectionState = "disconnected" | "connecting" | "connected";

export interface PlaybackSyncOptions {
  sessionId: string;
  deviceId: string;
  role: PlaybackRole;
  getState: () => PlaybackState;
  applyState: (state: PlaybackState) => void;
  onConnection?: (state: PlaybackConnectionState) => void;
}

export class PlaybackSync {
  readonly #options: PlaybackSyncOptions;
  readonly #lastSequenceByDevice = new Map<string, number>();
  #socket: WebSocket | null = null;
  #sequence = 0;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(options: PlaybackSyncOptions) {
    this.#options = options;
  }

  connect(): void {
    if (this.#socket || this.#closed) {
      return;
    }
    this.#options.onConnection?.("connecting");
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const url = new URL("/api/library/playback", `${protocol}//${location.host}`);
    url.searchParams.set("session", this.#options.sessionId);
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("open", () => {
      this.#reconnectAttempt = 0;
      this.#options.onConnection?.("connected");
      this.#send("hello", { sessionId: this.#options.sessionId });
      if (this.#options.role === "host") {
        this.publish();
      } else {
        this.#send("requestState", {});
      }
    });
    socket.addEventListener("message", (event) => this.#receive(String(event.data)));
    socket.addEventListener("close", () => this.#reconnect());
    socket.addEventListener("error", () => socket.close());
  }

  publish(): void {
    if (this.#options.role !== "host") {
      return;
    }
    this.#send("state", { state: this.#options.getState() });
  }

  disconnect(): void {
    this.#closed = true;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
    }
    this.#reconnectTimer = null;
    this.#socket?.close(1000, "Client disconnected");
    this.#socket = null;
    this.#options.onConnection?.("disconnected");
  }

  #receive(raw: string): void {
    let candidate: unknown;
    try {
      candidate = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = PlaybackMessageSchema.safeParse(candidate);
    if (!parsed.success || parsed.data.deviceId === this.#options.deviceId) {
      return;
    }
    const lastSequence = this.#lastSequenceByDevice.get(parsed.data.deviceId) ?? -1;
    if (parsed.data.sequence <= lastSequence) {
      return;
    }
    this.#lastSequenceByDevice.set(parsed.data.deviceId, parsed.data.sequence);
    if (parsed.data.type === "state") {
      this.#options.applyState(parsed.data.state);
    }
    if (parsed.data.type === "requestState" && this.#options.role === "host") {
      this.publish();
    }
  }

  #send(type: PlaybackMessage["type"], payload: Record<string, unknown>): void {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    this.#sequence += 1;
    this.#socket.send(
      JSON.stringify({
        schemaVersion: 1,
        type,
        deviceId: this.#options.deviceId,
        sequence: this.#sequence,
        sentAt: new Date().toISOString(),
        ...payload,
      }),
    );
  }

  #reconnect(): void {
    this.#socket = null;
    this.#options.onConnection?.("disconnected");
    if (this.#closed) {
      return;
    }
    const delay = Math.min(30_000, 500 * 2 ** this.#reconnectAttempt++);
    this.#reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
