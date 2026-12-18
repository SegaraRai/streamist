import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetUnusedClientMetadata, resolveClientMetadata } from "../src/auth/client-metadata.ts";
import { grantClient, oauth, oauthAuthorizationServerMetadata } from "../src/auth/oauth.ts";
import type { Env } from "../src/env.ts";
import { sha256 } from "../src/utils.ts";

const origin = "https://music.example";
const clientId = "https://agent.example/oauth/client.json";
const document = {
  client_id: clientId,
  client_name: "Example Agent",
  redirect_uris: ["http://127.0.0.1/callback"],
};

/** The accounts database as D1 answers it, over SQLite with every migration applied. */
function accounts() {
  const db = new DatabaseSync(":memory:");
  const folder = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .toSorted()) {
    db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  const prepare = (sql: string) => {
    const bound = (values: SQLInputValue[]) => ({
      first: async () => db.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...values) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
    });
    return { ...bound([]), bind: (...values: SQLInputValue[]) => bound(values) };
  };
  const env = { APP_ORIGIN: origin, ACCOUNTS: { prepare } } as unknown as Env;
  return { db, env };
}

const serve =
  (responses: Array<() => Response>, calls: string[] = []): typeof fetch =>
  async (url) => {
    calls.push(url instanceof Request ? url.url : url.toString());
    const next = responses.shift();
    if (!next) {
      throw new TypeError("offline");
    }
    return next();
  };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("kept metadata documents", () => {
  it("serves a fresh document without fetching, and a stale one only while fetching fails", async () => {
    const { db, env } = accounts();
    try {
      vi.useFakeTimers({ now: 1_000_000 });
      const calls: string[] = [];
      const fetcher = serve(
        [() => Response.json(document, { headers: { "cache-control": "max-age=600" } })],
        calls,
      );
      expect(await resolveClientMetadata(env, clientId, fetcher)).toMatchObject({
        ok: true,
        metadata: { clientName: "Example Agent" },
      });
      expect(await resolveClientMetadata(env, clientId, fetcher)).toMatchObject({ ok: true });
      expect(calls).toHaveLength(1);
      expect(db.prepare("SELECT expires_at FROM oauth_client_metadata").get()).toEqual({
        expires_at: 1_600_000,
      });

      // Expired and unreachable: the kept document still serves.
      vi.setSystemTime(2_000_000);
      expect(await resolveClientMetadata(env, clientId, fetcher)).toMatchObject({ ok: true });
      expect(calls).toHaveLength(2);

      // Expired and now invalid: it is dropped and the client refused.
      const invalid = serve([
        () => Response.json({ ...document, client_id: "https://x.example/c" }),
      ]);
      expect(await resolveClientMetadata(env, clientId, invalid)).toMatchObject({
        ok: false,
        transient: false,
      });
      expect(db.prepare("SELECT COUNT(*) AS n FROM oauth_client_metadata").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("keeps a document that a grant still names, for its name", () => {
    const { db } = accounts();
    try {
      db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('a','alice','Alice','a',1,1,1);
 INSERT INTO oauth_client_metadata VALUES ('${clientId}','Example Agent','[]',1,2);
 INSERT INTO oauth_client_metadata VALUES ('https://gone.example/c','Gone','[]',1,2);
 INSERT INTO oauth_grants VALUES ('family','a','${clientId}',NULL,1);
 `);
      db.prepare(forgetUnusedClientMetadata).run(10);
      expect(db.prepare("SELECT client_id FROM oauth_client_metadata").all()).toEqual([
        { client_id: clientId },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("authorizing metadata clients", () => {
  const authorize = (env: Env, redirectUri: string, cookie?: string) =>
    oauth.request(
      "/authorize?" +
        new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          code_challenge_method: "S256",
          code_challenge: "a".repeat(43),
          state: "opaque",
          resource: `${origin}/mcp`,
        }).toString(),
      cookie ? { headers: { cookie } } : {},
      env,
    );

  async function signedInCookie(db: DatabaseSync): Promise<string> {
    const token = "signed-in-session-token";
    const hash = await sha256(token);
    const now = Date.now();
    db.prepare(
      `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
       VALUES ('u1', 'alice', 'Alice', 'u1', ?, ?, 1)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at)
       VALUES ('s1', ?, 'u1', ?, ?, ?)`,
    ).run(hash, now + 60_000, now, now);
    return `streamist_session=${token}`;
  }

  it("advertises support for metadata documents", () => {
    expect(oauthAuthorizationServerMetadata(origin)).toMatchObject({
      client_id_metadata_document_supported: true,
    });
  });

  it("does not fetch metadata or write to D1 before the caller is signed in", async () => {
    const { db, env } = accounts();
    try {
      const calls: string[] = [];
      vi.stubGlobal("fetch", serve([() => Response.json(document)], calls));
      const response = await authorize(env, "http://127.0.0.1:49152/callback");
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain("/login?");
      expect(calls).toEqual([]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM oauth_client_metadata").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("does not fetch metadata or write to D1 on /token", async () => {
    const { db, env } = accounts();
    try {
      const calls: string[] = [];
      vi.stubGlobal("fetch", serve([() => Response.json(document)], calls));
      const response = await oauth.request(
        "/token",
        {
          method: "POST",
          body: new URLSearchParams({
            client_id: clientId,
            grant_type: "authorization_code",
            code: "unknown-code",
            code_verifier: "a".repeat(43),
            redirect_uri: "http://127.0.0.1:49152/callback",
          }),
        },
        env,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      expect(calls).toEqual([]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM oauth_client_metadata").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("sends the person on only to a redirect URI the document registers", async () => {
    const { db, env } = accounts();
    try {
      const cookie = await signedInCookie(db);
      vi.stubGlobal("fetch", serve([() => Response.json(document)]));
      const accepted = await authorize(env, "http://127.0.0.1:49152/callback", cookie);
      expect(accepted.status).toBe(302);
      expect(accepted.headers.get("location")).toContain("/oauth/consent?");

      const refused = await authorize(env, "https://attacker.example/callback", cookie);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: "invalid_request" });
    } finally {
      db.close();
    }
  });

  it("shows the error itself when the document cannot be used", async () => {
    const { db, env } = accounts();
    try {
      const cookie = await signedInCookie(db);
      vi.stubGlobal("fetch", serve([() => new Response(null, { status: 404 })]));
      const response = await authorize(env, "http://127.0.0.1:49152/callback", cookie);
      expect(response.status).toBe(400);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.json()).toMatchObject({ error: "invalid_client" });
    } finally {
      db.close();
    }
  });

  it("shows a grant of a metadata client by its claimed name and its host", () => {
    expect(grantClient(clientId, "Example Agent", origin)).toEqual({
      id: clientId,
      name: "Example Agent",
      platform: "MCP",
      host: "agent.example",
    });
    expect(grantClient(clientId, null, origin)).toMatchObject({ name: "agent.example" });
    expect(grantClient("streamist-cli", null, origin)).toMatchObject({ host: null });
    expect(grantClient("unknown", null, origin)).toBeNull();
  });
});
