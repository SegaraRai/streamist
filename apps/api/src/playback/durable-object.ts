import { LIMITS } from "@streamist/core/limits";
import {
  EMPTY_SESSION,
  PlaybackClientMessageSchema,
  PlaybackDeviceInfoSchema,
  PlaybackHub,
  PlaybackSessionSchema,
  type ChangeNotice,
  type HubConnection,
  type HubStore,
  type PlaybackCommandError,
  type PlaybackControlRequest,
  type PlaybackDevice,
  type PlaybackServerMessage,
  type PlaybackSession,
} from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import type { ErasedPlays } from "../library/plays.ts";
import { randomToken } from "../utils.ts";
import consumeTicket from "./consume-ticket.sql";
import deleteTickets from "./delete-tickets.sql";
import getDevice from "./get-device.sql";
import getSession from "./get-session.sql";
import insertTicket from "./insert-ticket.sql";
import pruneExpiredTickets from "./prune-expired-tickets.sql";
import pruneStaleDevices from "./prune-stale-devices.sql";
import saveDevice from "./save-device.sql";
import saveSession from "./save-session.sql";
import { preparePlayback } from "./schema.ts";
import trimDevices from "./trim-devices.sql";

/** Maximum client messages allowed per second before closing the connection as misbehaving. */
const MESSAGES_PER_SECOND = 20;

/** WebSocket connection ticket TTL in milliseconds. */
const TICKET_MILLIS = 30_000;

/** Inactivity duration (ms) after which disconnected devices are pruned. */
const DEVICE_RETENTION_MILLIS = 180 * 24 * 60 * 60 * 1000;

interface Attachment {
  id: string;
  /** The sign-in that opened the connection, which closes with it. */
  credential: string;
  deviceId: DeviceId | null;
  focusedAt: number;
}

export interface PlaybackOverview {
  serverTime: number;
  devices: PlaybackDevice[];
  session: PlaybackSession;
}

/**
 * Playback hub Durable Object for a single profile. Maintains hibernatable WebSockets for
 * connected clients so idle connections incur no compute cost between messages.
 */
export class PlaybackDurableObject extends DurableObject<Env> {
  /** Per-connection message count in the current second (reset on hibernation). */
  readonly #messageRates = new WeakMap<
    WebSocket,
    {
      second: number;
      count: number;
    }
  >();
  readonly #sql: SqlStorage;
  readonly #hub: PlaybackHub;
  /** Sockets currently being closed and excluded from active device lookups. */
  readonly #closing = new Set<WebSocket>();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);

    this.#sql = state.storage.sql;
    state.storage.transactionSync(() => preparePlayback(this.#sql));
    this.#hub = new PlaybackHub(() => this.#connections(), this.#store());
    // Auto-reply to client keepalive pings without waking the Durable Object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** A single-use ticket for `fetch` to accept a connection of the sign-in `credential` with. */
  issueTicket(credential: string): string {
    const ticket = randomToken();
    const now = Date.now();
    pruneExpiredTickets.runSync(this.#sql, {
      now,
    });
    insertTicket.runSync(this.#sql, {
      ticket,
      credential,
      expiresAt: now + TICKET_MILLIS,
    });
    return ticket;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", {
        status: 426,
      });
    }
    const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
    const consumed = consumeTicket.runSync(this.#sql, {
      ticket,
      now: Date.now(),
    });
    if (!consumed) {
      return Response.json(
        {
          error: {
            message: "Invalid playback ticket",
            status: 401,
          },
        },
        {
          status: 401,
        },
      );
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const attachment: Attachment = {
      id: crypto.randomUUID(),
      credential: consumed.credential,
      deviceId: null,
      focusedAt: 0,
    };
    server.serializeAttachment(attachment);
    this.ctx.acceptWebSocket(server);
    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  /** Returns current devices and playback session state for HTTP callers. */
  overview(): PlaybackOverview {
    return this.#hub.overview();
  }

  /** Tells connected clients what to read again. */
  notice(notice: ChangeNotice): void {
    this.#hub.notice(notice);
  }

  /** Clears erased plays from the hub's last-played session state. */
  forgetHistory(erased: ErasedPlays): void {
    this.#hub.forgetHistory(erased);
  }

  /** Closes all WebSocket connections so clients reconnect to the newly active library's hub. */
  disconnect(): void {
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(1012, "The library was replaced");
    }
  }

  /** Closes the connections of a sign-in that has ended, and drops the tickets it has left. */
  closeConnections(credential: string): void {
    deleteTickets.runSync(this.#sql, {
      credential,
    });
    for (const socket of this.ctx.getWebSockets()) {
      if ((socket.deserializeAttachment() as Attachment).credential === credential) {
        socket.close(1008, "Signed out");
      }
    }
  }

  /** Executes a playback command or transfer for HTTP callers. */
  control(request: PlaybackControlRequest): {
    error: PlaybackCommandError | null;
  } {
    return {
      error: this.#hub.control(request),
    };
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
      // Ignore unrecognized messages from newer clients for forward compatibility.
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
      this.#messageRates.set(socket, {
        second,
        count: 1,
      });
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
    let attachment = socket.deserializeAttachment() as Attachment;
    return {
      id: attachment.id,
      // Read updated attachment fields dynamically after `remember()` mutates them.
      get deviceId() {
        return attachment.deviceId;
      },
      get focusedAt() {
        return attachment.focusedAt;
      },
      send(message: PlaybackServerMessage) {
        try {
          socket.send(JSON.stringify(message));
        } catch {
          // The socket closed meanwhile; its close event updates the hub.
        }
      },
      remember(deviceId, focusedAt) {
        attachment = {
          ...attachment,
          deviceId,
          focusedAt,
        };
        socket.serializeAttachment(attachment);
      },
    };
  }

  #store(): HubStore {
    const sql = this.#sql;
    const storage = this.ctx.storage;
    return {
      session() {
        const row = getSession.runSync(sql);
        if (!row) {
          return EMPTY_SESSION;
        }
        const parsed = PlaybackSessionSchema.safeParse(JSON.parse(row.payload));
        return parsed.success ? parsed.data : EMPTY_SESSION;
      },
      saveSession(session) {
        saveSession.runSync(sql, {
          payload: JSON.stringify(session),
        });
      },
      device(deviceId) {
        const row = getDevice.runSync(sql, {
          deviceId,
        });
        if (!row) {
          return null;
        }
        const parsed = PlaybackDeviceInfoSchema.safeParse(JSON.parse(row.payload));
        return parsed.success ? parsed.data : null;
      },
      saveDevice(device) {
        const now = Date.now();
        saveDevice.runSync(sql, {
          deviceId: device.deviceId,
          payload: JSON.stringify(device),
          updatedAt: now,
        });
        // Enforce a bounded device limit by evicting the least recently seen device.
        trimDevices.runSync(sql, {
          limit: LIMITS.playbackDevices,
        });
        pruneStaleDevices.runSync(sql, {
          cutoff: now - DEVICE_RETENTION_MILLIS,
        });
      },
      setAlarm(at) {
        void (at === null ? storage.deleteAlarm() : storage.setAlarm(at));
      },
    };
  }
}
