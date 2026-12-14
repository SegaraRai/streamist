import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import type { AppEnv, Principal } from "../auth/principal.ts";
import type { Env } from "../env.ts";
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
        return { success: seen.filter((candidate) => candidate === key).length <= allowed };
      },
    },
  };
}

const principal = (clientId: string | null): Principal =>
  ({
    user: { id: "user", durableObjectName: "library" },
    scopes: new Set(),
    clientId,
    credential: clientId ? `grant:${clientId}` : "session:hash",
  }) as unknown as Principal;

describe("rate limits", () => {
  it("refuses an address past its limit with Retry-After and a code", async () => {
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

  it("counts MCP and CLI tokens apart from browsers, and media apart from both", async () => {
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

  it("does not count again the requests an MCP tool makes", async () => {
    const agent = limiter(0);
    const app = new Hono<AppEnv>();
    app.get("*", async (context) => {
      return (await limitPrincipal(context, principal("streamist-mcp-http"))) ?? context.text("ok");
    });
    const env = { RATE_LIMIT_AGENT: agent.binding } as Env;

    const response = await app.request(
      markInternalRequest(new Request("http://api.test/api/library")),
      undefined,
      env,
    );
    expect(response.status).toBe(200);
    expect(agent.seen).toEqual([]);
  });

  it("counts IPv6 by its subscriber prefix and IPv4 by its address", () => {
    const address = (ip: string) =>
      clientAddress(new Request("http://api.test/", { headers: { "cf-connecting-ip": ip } }));

    expect(address("2001:db8:1234:56ff:1::1")).toBe("2001:db8:1234::/48");
    expect(address("2001:db8:1234:5600:ffff::9")).toBe(address("2001:db8:1234:56aa::1"));
    expect(address("2001:db8:1235::1")).not.toBe(address("2001:db8:1234::1"));
    expect(address("2001:DB8::1")).toBe("2001:db8:0::/48");
    expect(address("::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(address("192.0.2.7")).toBe("192.0.2.7");
  });
});
