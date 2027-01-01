import { Hono } from "hono";
import { describe, expect, it, vi } from "vite-plus/test";

import { oauth } from "../auth/oauth.ts";
import { authenticate, type AppEnv, type Principal } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { media as mediaRoutes } from "../media/routes.ts";
import {
  clientAddress,
  limitByAddress,
  limitPrincipal,
  markInternalRequest,
} from "./rate-limit.ts";

/** A rate limiter that allows each key a fixed number of requests and records what it saw. */
function limiter(allowed: number) {
  const seen: string[] = [];
  return {
    seen,
    binding: {
      async limit({ key }: { key: string }) {
        seen.push(key);
        return {
          success: seen.filter((candidate) => candidate === key).length <= allowed,
        };
      },
    },
  };
}

const principal = (clientId: string | null): Principal =>
  ({
    user: {
      id: "user",
      durableObjectName: "library",
    },
    scopes: new Set(),
    clientId,
    credential: clientId ? `grant:${clientId}` : "session:hash",
  }) as unknown as Principal;

describe("rate limits", () => {
  it("rejects an address exceeding its limit with Retry-After and error code", async () => {
    const auth = limiter(1);
    const app = new Hono<{ Bindings: Env }>();
    app.post("/login", limitByAddress("RATE_LIMIT_AUTH", "auth"), (context) => context.text("ok"));
    const env = { RATE_LIMIT_AUTH: auth.binding } as Env;
    const request = () =>
      app.request("/login", { method: "POST", headers: { "cf-connecting-ip": "192.0.2.1" } }, env);

    expect((await request()).status).toBe(200);
    const refused = await request();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect(auth.seen).toEqual(["auth:192.0.2.1", "auth:192.0.2.1"]);
  });

  it("tracks MCP/CLI tokens, browser sessions, and media requests under separate buckets", async () => {
    const api = limiter(10);
    const agent = limiter(10);
    const media = limiter(10);
    const env = {
      RATE_LIMIT_API: api.binding,
      RATE_LIMIT_AGENT: agent.binding,
      RATE_LIMIT_MEDIA: media.binding,
    } as Env;
    const app = new Hono<AppEnv>();
    app.get("*", async (context) => {
      const clientId = context.req.query("client") ?? null;
      return (await limitPrincipal(context, principal(clientId))) ?? context.text("ok");
    });

    await app.request("/api/library", undefined, env);
    await app.request("/api/library?client=streamist-cli", undefined, env);
    await app.request("/api/library?client=streamist-windows", undefined, env);
    await app.request("/media/audio/x", undefined, env);

    expect(api.seen).toEqual(["session:hash", "grant:streamist-windows"]);
    expect(agent.seen).toEqual(["grant:streamist-cli"]);
    expect(media.seen).toEqual(["session:hash"]);
  });

  it("does not double-count internal API requests dispatched by MCP tools", async () => {
    const agent = limiter(0);
    const app = new Hono<AppEnv>();
    app.get("*", async (context) => {
      return (await limitPrincipal(context, principal("streamist-mcp-http"))) ?? context.text("ok");
    });
    const env = {
      RATE_LIMIT_AGENT: agent.binding,
    } as Env;

    const response = await app.request(
      markInternalRequest(new Request("http://api.test/api/library")),
      undefined,
      env,
    );
    expect(response.status).toBe(200);
    expect(agent.seen).toEqual([]);
  });

  it("keys IPv6 rate limits by /48 subscriber prefix and IPv4 by full address", () => {
    const address = (ip: string) =>
      clientAddress(new Request("http://api.test/", { headers: { "cf-connecting-ip": ip } }));

    expect(address("2001:db8:1234:56ff:1::1")).toBe("2001:db8:1234::/48");
    expect(address("2001:db8:1234:5600:ffff::9")).toBe(address("2001:db8:1234:56aa::1"));
    expect(address("2001:db8:1235::1")).not.toBe(address("2001:db8:1234::1"));
    expect(address("2001:DB8::1")).toBe("2001:db8:0::/48");
    expect(address("::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(address("192.0.2.7")).toBe("192.0.2.7");
  });

  it("blocks repeated failed authentication attempts before touching D1", async () => {
    const pub = limiter(1);
    const prepare = vi.fn(() => {
      const bound = {
        first: async () => null,
        all: async () => ({ results: [] }),
      };
      return { ...bound, bind: () => bound };
    });
    const env = {
      RATE_LIMIT_PUBLIC: pub.binding,
      ACCOUNTS: {
        batch: async () => [],
        prepare,
      },
    } as unknown as Env;
    const app = new Hono<AppEnv>();
    app.get("/api/test", authenticate, (context) => context.text("ok"));
    const call = () =>
      app.request(
        "/api/test",
        {
          headers: {
            "cf-connecting-ip": "198.51.100.42",
            authorization: `Bearer ${"a".repeat(43)}`,
          },
        },
        env,
      );

    expect((await call()).status).toBe(401);
    expect(prepare).toHaveBeenCalledTimes(1);

    // Second failure trips the limit and blocks the address in this isolate.
    expect((await call()).status).toBe(429);
    expect(prepare).toHaveBeenCalledTimes(2);

    // Third attempt is refused before querying D1.
    expect((await call()).status).toBe(429);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("rate limits /oauth/revoke and /api/media/archives/:token by address", async () => {
    const pub = limiter(1);
    const prepare = vi.fn(() => {
      const bound = {
        first: async () => null,
        all: async () => ({
          results: [],
        }),
      };
      return {
        ...bound,
        bind: () => bound,
      };
    });
    const env = {
      APP_ORIGIN: "https://streamist.example",
      RATE_LIMIT_PUBLIC: pub.binding,
      ACCOUNTS: { batch: async () => [], prepare },
    } as unknown as Env;

    const revoke = () =>
      oauth.request(
        "/revoke",
        {
          method: "POST",
          headers: {
            "cf-connecting-ip": "198.51.100.43",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            client_id: "streamist-cli",
            token: "not-a-real-token",
          }),
        },
        env,
      );
    expect((await revoke()).status).toBe(200);
    expect((await revoke()).status).toBe(429);

    const archive = () =>
      mediaRoutes.request(
        `/api/media/archives/${"b".repeat(43)}`,
        { headers: { "cf-connecting-ip": "198.51.100.44" } },
        env,
      );
    expect((await archive()).status).toBe(404);
    expect((await archive()).status).toBe(429);
  });
});
