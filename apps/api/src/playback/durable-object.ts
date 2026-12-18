import {
  LIMITS,
  EMPTY_SESSION,
  PlaybackClientMessageSchema,
  PlaybackDeviceInfoSchema,
  PlaybackHub,
  PlaybackSessionSchema,
  type DeviceId,
  type HubConnection,
  type HubStore,
  type PlaybackCommandError,
  type PlaybackControlRequest,
  type PlaybackDevice,
  type PlaybackServerMessage,
  type PlaybackSession,
} from "@streamist/core";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { randomToken } from "../utils.ts";

/** A player reports state a few times a second at most; far more is a broken client. */
const MESSAGES_PER_SECOND = 20;

/** How long a connection ticket stays valid: long enough to open a socket right away. */
const TICKET_MILLIS = 30_000;

/** Devices that have not connected for this long are forgotten. */
const DEVICE_RETENTION_MILLIS = 180 * 24 * 60 * 60 * 1000;

interface Attachment {
  id: string;
  deviceId: DeviceId | null;
  focusedAt: number;
}

export interface PlaybackOverview {
  serverTime: number;
  devices: PlaybackDevice[];
  session: PlaybackSession;
}

/**
 * The playback hub of one account. Every open client keeps a hibernatable WebSocket here; the
 * object sleeps between messages, so an idle connection costs nothing but the connection.
 */
export class PlaybackDurableObject extends DurableObject<Env> {
  /** Messages each connection sent in its current second; forgotten on hibernation. */
  readonly #messageRates = new WeakMap<
    WebSocket,
    {
      second: number;
      count: number;
    }
  >();
  readonly #sql: SqlStorage;
  readonly #hub: PlaybackHub;
  /** Sockets whose close is being handled: they are no device any more. */
  readonly #closing = new Set<WebSocket>();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#sql = state.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS playback_session (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS playback_tickets (
        ticket TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS playback_devices (
        device_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this.#hub = new PlaybackHub(() => this.#connections(), this.#store());
    // Clients ping to keep their connection and notice a dead one; answering needs no wake-up.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** A single-use ticket for `fetch` to accept a connection with. */
  issueTicket(): string {
    const ticket = randomToken();
    const now = Date.now();
    this.#sql.exec("DELETE FROM playback_tickets WHERE expires_at <= ?", now);
    this.#sql.exec(
      "INSERT INTO playback_tickets (ticket, expires_at) VALUES (?, ?)",
      ticket,
      now + TICKET_MILLIS,
    );
    return ticket;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
    const consumed = this.#sql.exec(
      "DELETE FROM playback_tickets WHERE ticket = ? AND expires_at > ? RETURNING ticket",
      ticket,
      Date.now(),
    );
    if (consumed.toArray().length === 0) {
      return Response.json(
        { error: { message: "Invalid playback ticket", status: 401 } },
        { status: 401 },
      );
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const attachment: Attachment = { id: crypto.randomUUID(), deviceId: null, focusedAt: 0 };
    server.serializeAttachment(attachment);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The devices and the session, for clients without a connection. */
  overview(): PlaybackOverview {
    return this.#hub.overview();
  }

  /** The library is now at `revision`: the connected pages pull what changed. */
  libraryChanged(revision: number): void {
    this.#hub.libraryChanged(revision);
  }

  /** The account's imports moved on: the connected pages read them again. */
  jobsChanged(): void {
    this.#hub.jobsChanged();
  }

  /** Runs a command or transfer for a client without a connection. */
  control(request: PlaybackControlRequest): { error: PlaybackCommandError | null } {
    return { error: this.#hub.control(request) };
  }

  override webSocketMessage(socket: WebSocket, message: ArrayBuffer | string): void {
    if (!this.#withinMessageRate(socket)) {
      // A client sending this fast is broken; it reconnects with backoff.
      socket.close(1008, "Too many messages");
      return;
    }
    if (typeof message !== "string" || message.length > LIMITS.playbackMessageBytes) {
      socket.close(1009, "Message too large");
      return;
    }
    let candidate: unknown;
    try {
      candidate = JSON.parse(message);
    } catch {
      socket.close(1007, "Invalid message");
      return;
    }
    const parsed = PlaybackClientMessageSchema.safeParse(candidate);
    if (!parsed.success) {
      // A newer client may send what this hub does not know; ignoring it keeps them compatible.
      return;
    }
    const connection = this.#connection(socket);
    if (parsed.data.type !== "hello" && connection.deviceId === null) {
      return;
    }
    this.#hub.message(connection, parsed.data);
  }

  /** Counts a message in the connection's current second; pings are answered before this. */
  #withinMessageRate(socket: WebSocket): boolean {
    const second = Math.floor(Date.now() / 1_000);
    const rate = this.#messageRates.get(socket);
    if (!rate || rate.second !== second) {
      this.#messageRates.set(socket, { second, count: 1 });
      return true;
    }
    rate.count += 1;
    return rate.count <= MESSAGES_PER_SECOND;
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    this.#closed(socket);
    try {
      socket.close(code === 1005 ? 1000 : code, "Closed");
    } catch {
      // Already closed.
    }
  }

  override webSocketError(socket: WebSocket): void {
    this.#closed(socket);
  }

  override alarm(): void {
    this.#hub.alarm();
  }

  #closed(socket: WebSocket): void {
    this.#closing.add(socket);
    try {
      this.#hub.close(this.#connection(socket));
    } finally {
      this.#closing.delete(socket);
    }
  }

  #connections(): HubConnection[] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => !this.#closing.has(socket) && socket.readyState === WebSocket.OPEN)
      .map((socket) => this.#connection(socket));
  }

  #connection(socket: WebSocket): HubConnection {
    const attachment = socket.deserializeAttachment() as Attachment;
    return {
      id: attachment.id,
      deviceId: attachment.deviceId,
      focusedAt: attachment.focusedAt,
      send(message: PlaybackServerMessage) {
        try {
          socket.send(JSON.stringify(message));
        } catch {
          // The socket closed meanwhile; its close event updates the hub.
        }
      },
      remember(deviceId, focusedAt) {
        socket.serializeAttachment({ ...attachment, deviceId, focusedAt } satisfies Attachment);
      },
    };
  }

  #store(): HubStore {
    const sql = this.#sql;
    const storage = this.ctx.storage;
    return {
      session() {
        const row = sql
          .exec<{ payload: string }>("SELECT payload FROM playback_session")
          .toArray()[0];
        if (!row) {
          return EMPTY_SESSION;
        }
        const parsed = PlaybackSessionSchema.safeParse(JSON.parse(row.payload));
        return parsed.success ? parsed.data : EMPTY_SESSION;
      },
      saveSession(session) {
        sql.exec(
          `INSERT INTO playback_session (id, payload) VALUES (1, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
          JSON.stringify(session),
        );
      },
      device(deviceId) {
        const row = sql
          .exec<{ payload: string }>(
            "SELECT payload FROM playback_devices WHERE device_id = ?",
            deviceId,
          )
          .toArray()[0];
        if (!row) {
          return null;
        }
        const parsed = PlaybackDeviceInfoSchema.safeParse(JSON.parse(row.payload));
        return parsed.success ? parsed.data : null;
      },
      saveDevice(device) {
        const now = Date.now();
        sql.exec(
          `INSERT INTO playback_devices (device_id, payload, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (device_id) DO UPDATE SET payload = excluded.payload,
             updated_at = excluded.updated_at`,
          device.deviceId,
          JSON.stringify(device),
          now,
        );
        // The hub remembers a bounded number of devices: the least recently seen goes first.
        sql.exec(
          `DELETE FROM playback_devices WHERE device_id NOT IN (
             SELECT device_id FROM playback_devices ORDER BY updated_at DESC LIMIT ?)`,
          LIMITS.playbackDevices,
        );
        sql.exec(
          "DELETE FROM playback_devices WHERE updated_at < ?",
          now - DEVICE_RETENTION_MILLIS,
        );
      },
      setAlarm(at) {
        void (at === null ? storage.deleteAlarm() : storage.setAlarm(at));
      },
    };
  }
}
