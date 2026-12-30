import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { playbackSummary } from "@streamist/core/playback";
import { expect, it, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

vi.stubGlobal(
  "WebSocketRequestResponsePair",
  class WebSocketRequestResponsePair {
    readonly request: string;
    readonly response: string;
    constructor(request: string, response: string) {
      this.request = request;
      this.response = response;
    }
  },
);

const { PlaybackDurableObject } = await import("../src/playback/durable-object.ts");
const { preparePlayback } = await import("../src/playback/schema.ts");

function createSqlStorage(db: DatabaseSync): SqlStorage {
  return {
    databaseSize: 0,
    exec(sql: string, ...args: SQLInputValue[]) {
      const body = sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/u, "");
      const returnsRows = /^\s*(SELECT|WITH|PRAGMA)\b/iu.test(body) || /\bRETURNING\b/iu.test(body);
      if (!args.length && !returnsRows) {
        db.exec(sql);
        return {
          toArray: () => [],
        };
      }
      const rows = db.prepare(sql).all(...args);
      return {
        toArray: () => rows,
      };
    },
  } as unknown as SqlStorage;
}

it("issues and consumes single-use playback tickets via Reylo SQL queries", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const state = {
      storage: {
        transactionSync: <T>(run: () => T) => run(),
        sql: createSqlStorage(db),
        deleteAlarm: async () => {},
        setAlarm: async () => {},
      },
      setWebSocketAutoResponse() {},
      getWebSockets: () => [],
      acceptWebSocket() {},
    } as unknown as DurableObjectState;

    const hub = new PlaybackDurableObject(state, {} as never);
    const ticket = hub.issueTicket("session:1");
    expect(ticket).toBeTruthy();

    // Missing upgrade header is rejected before consuming the ticket.
    const noUpgrade = await hub.fetch(new Request(`https://example.test/?ticket=${ticket}`));
    expect(noUpgrade.status).toBe(426);

    // Invalid ticket is rejected with 401.
    const invalid = await hub.fetch(
      new Request("https://example.test/?ticket=bogus", { headers: { upgrade: "websocket" } }),
    );
    expect(invalid.status).toBe(401);

    // Overview reads empty session cleanly from playback_session.
    const overview = hub.overview();
    expect(overview.devices).toEqual([]);
  } finally {
    db.close();
  }
});

it("persists the account history and serves the same summary after hibernation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const deviceId = "0198ad68-0e00-7000-8000-00000000000d";
    const trackId = "0198ad68-0e00-7000-8000-000000000001";
    const socket = {
      deserializeAttachment: () => ({
        id: "player",
        deviceId,
        focusedAt: 0,
      }),
      send: vi.fn(),
    } as unknown as WebSocket;
    const state = {
      storage: { transactionSync: <T>(run: () => T) => run(), sql: createSqlStorage(db) },
      getWebSockets: () => [],
      setWebSocketAutoResponse() {},
    } as unknown as DurableObjectState;
    const hub = new PlaybackDurableObject(state, {} as never);
    db.prepare("INSERT INTO playback_session VALUES (1, ?)").run(
      JSON.stringify({
        revision: 12,
        generation: 0,
        history: [],
        activeConnectionId: "player",
        activeDeviceId: deviceId,
        lastActiveDeviceId: deviceId,
        state: null,
      }),
    );
    hub.webSocketMessage(
      socket,
      JSON.stringify({
        type: "state",
        generation: 0,
        started: "play-1",
        state: {
          playing: true,
          positionMs: 500,
          repeat: "off",
          shuffled: false,
          queue: {
            id: "q",
            context: null,
            trackIds: [trackId],
            startedAt: "2026-01-01T00:00:00.000Z",
            start: 0,
            seed: null,
            ops: [],
            current: 0,
            currentTrackId: trackId,
          },
        },
      }),
    );
    const restored = new PlaybackDurableObject(state, {} as never);
    expect(playbackSummary(restored.overview().session)).toEqual({
      revision: 13,
      currentTrackId: trackId,
      trackIds: [trackId],
      playing: true,
    });
    expect(restored.overview().session.history).toMatchObject([
      {
        id: "play-1",
        trackId,
      },
    ]);
  } finally {
    db.close();
  }
});

it("restores active device state after the playing device reconnects", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const deviceId = "0198ad68-0e00-7000-8000-00000000000d";
    const sockets: WebSocket[] = [];
    const open = (id: string) => {
      let attachment: unknown = {
        id,
        deviceId: null,
        focusedAt: 0,
      };
      const socket = {
        readyState: 1,
        send: vi.fn(),
        close() {},
        // As the runtime does, what is read is a copy of what was written.
        serializeAttachment: (value: unknown) => (attachment = structuredClone(value)),
        deserializeAttachment: () => structuredClone(attachment),
      };
      sockets.push(socket as unknown as WebSocket);
      return socket as unknown as WebSocket;
    };
    vi.stubGlobal("WebSocket", {
      OPEN: 1,
    });
    const hub = new PlaybackDurableObject(
      {
        storage: {
          transactionSync: <T>(run: () => T) => run(),
          sql: createSqlStorage(db),
          setAlarm: async () => {},
          deleteAlarm: async () => {},
        },
        getWebSockets: () => sockets,
        setWebSocketAutoResponse() {},
      } as unknown as DurableObjectState,
      {} as never,
    );
    const say = (socket: WebSocket, message: unknown) =>
      hub.webSocketMessage(socket, JSON.stringify(message));
    const hello = {
      type: "hello",
      device: {
        deviceId,
        name: "Phone",
        kind: "android",
        canPlay: true,
        volume: 1,
      },
    };
    const first = open("first");
    say(first, hello);
    say(first, {
      type: "transfer",
      deviceId,
    });
    expect(hub.overview().session.activeDeviceId).toBe(deviceId);

    sockets.splice(0);
    hub.webSocketClose(first, 1006);
    say(open("second"), {
      ...hello,
      previousConnectionId: "first",
    });

    const { session, devices } = hub.overview();
    expect(session).toMatchObject({
      activeDeviceId: deviceId,
      lastActiveDeviceId: deviceId,
      activeConnectionId: "second",
    });
    expect(devices).toMatchObject([
      {
        deviceId,
        active: true,
      },
    ]);
  } finally {
    db.close();
  }
});

it("preserves playback_devices rows when migrating legacy nullable primary keys", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE playback_session (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
      CREATE TABLE playback_tickets (ticket TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE playback_devices (
        device_id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO playback_devices VALUES ('device', '{"volume":1}', 5);
    `);
    const sql = createSqlStorage(db);
    // Every start prepares the tables, and only the first has anything to do.
    for (let start = 0; start < 2; start += 1) {
      preparePlayback(sql);
      expect(db.prepare("SELECT * FROM playback_devices").all()).toEqual([
        { device_id: "device", payload: '{"volume":1}', updated_at: 5 },
      ]);
      expect(() => {
        db.exec("INSERT INTO playback_devices VALUES (NULL, '', 0)");
      }).toThrow("NOT NULL");
    }
  } finally {
    db.close();
  }
});

it("closes only the connections and tickets of the sign-in that ended", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const open = (credential: string) => ({
      deserializeAttachment: () => ({ id: credential, credential, deviceId: null, focusedAt: 0 }),
      close: vi.fn(),
    });
    const ended = open("session:1");
    const other = open("grant:1");
    const hub = new PlaybackDurableObject(
      {
        storage: {
          transactionSync: <T>(run: () => T) => run(),
          sql: createSqlStorage(db),
        },
        getWebSockets: () => [ended, other],
        setWebSocketAutoResponse() {},
      } as unknown as DurableObjectState,
      {} as never,
    );
    hub.issueTicket("session:1");
    const kept = hub.issueTicket("grant:1");
    hub.closeConnections("session:1");
    expect(ended.close).toHaveBeenCalledOnce();
    expect(other.close).not.toHaveBeenCalled();
    expect(db.prepare("SELECT ticket FROM playback_tickets").all()).toEqual([{ ticket: kept }]);
  } finally {
    db.close();
  }
});
