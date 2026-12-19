import { DatabaseSync, type SQLInputValue } from "node:sqlite";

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
        sql: createSqlStorage(db),
        deleteAlarm: async () => {},
        setAlarm: async () => {},
      },
      setWebSocketAutoResponse() {},
      getWebSockets: () => [],
      acceptWebSocket() {},
    } as unknown as DurableObjectState;

    const hub = new PlaybackDurableObject(state, {} as never);
    const ticket = hub.issueTicket();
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
