import { describe, expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import {
  clientById,
  consentChoices,
  consentScope,
  oauth,
  requestedScope,
  validRedirectUri,
  type NativeClient,
} from "./oauth.ts";

const client = (id: NativeClient["id"]) => clientById(id)!;

describe("native OAuth client policy", () => {
  const windows = client("streamist-windows");
  const android = client("streamist-android");
  const androidDebug = client("streamist-android-debug");

  it("accepts only ephemeral loopback redirects for Windows", () => {
    expect(
      validRedirectUri(windows, "http://127.0.0.1:49152/oauth/callback", "https://streamist.app"),
    ).toBe(true);
    expect(
      validRedirectUri(windows, "http://localhost:49152/oauth/callback", "https://streamist.app"),
    ).toBe(false);
    expect(
      validRedirectUri(windows, "https://127.0.0.1:49152/oauth/callback", "https://streamist.app"),
    ).toBe(false);
    expect(validRedirectUri(windows, "http://127.0.0.1:49152/other", "https://streamist.app")).toBe(
      false,
    );
  });

  it("accepts the release scheme on self-hosted origins and the legacy claimed App Link", () => {
    expect(
      validRedirectUri(android, "app.streamist.player:/oauth/callback", "https://custom.example"),
    ).toBe(true);
    expect(
      validRedirectUri(
        android,
        "app.streamist.player://evil.example/oauth/callback",
        "https://custom.example",
      ),
    ).toBe(false);
    expect(
      validRedirectUri(
        android,
        "https://streamist.app/oauth/native/android/callback",
        "https://streamist.app",
      ),
    ).toBe(true);
    expect(
      validRedirectUri(
        android,
        "https://evil.example/oauth/native/android/callback",
        "https://streamist.app",
      ),
    ).toBe(false);
  });

  it("no longer accepts the retired staging package", () => {
    expect(
      validRedirectUri(
        android,
        "app.streamist.player.staging:/oauth/callback",
        "https://custom.example",
      ),
    ).toBe(false);
    expect(
      validRedirectUri(
        androidDebug,
        "app.streamist.player.staging.debug:/oauth/callback",
        "https://custom.example",
      ),
    ).toBe(false);
  });

  it("isolates the Android debug client on its custom scheme", () => {
    expect(
      validRedirectUri(
        androidDebug,
        "app.streamist.player.debug:/oauth/callback",
        "https://streamist.example",
      ),
    ).toBe(true);
    expect(
      validRedirectUri(
        androidDebug,
        "https://streamist.app/oauth/native/android/callback",
        "https://streamist.app",
      ),
    ).toBe(false);
    expect(
      validRedirectUri(
        androidDebug,
        "app.streamist.player.debug:/oauth/callback",
        "https://streamist.app",
      ),
    ).toBe(true);
    expect(
      validRedirectUri(
        android,
        "app.streamist.player.debug:/oauth/callback",
        "https://streamist.app",
      ),
    ).toBe(false);
  });

  it("grants each client at most its own scopes", () => {
    expect(requestedScope(windows, undefined)).toBe(
      "account:read account:write library:read library:write playback uploads offline_access",
    );
    expect(requestedScope(client("streamist-cli"), undefined)).toBe(
      "account:read library:read library:write playback uploads offline_access",
    );
    expect(requestedScope(client("streamist-cli"), "library:read account:write")).toBeNull();
    expect(requestedScope(windows, "offline_access library:read")).toBe(
      "library:read offline_access",
    );
    expect(requestedScope(windows, "library offline_access")).toBeNull();
    expect(requestedScope(windows, "offline_access")).toBeNull();
  });
});

describe("MCP resource indicator", () => {
  const env = { APP_ORIGIN: "https://streamist.example" } as Env;
  const query = new URLSearchParams({
    client_id: "streamist-mcp-http",
    redirect_uri: "http://127.0.0.1:5000/oauth/callback",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: "a".repeat(43),
    state: "opaque",
  });
  it("requires exactly the configured resource before login", async () => {
    for (const suffix of [
      "",
      "&resource=https://other.example/mcp",
      "&resource=https://streamist.example/mcp&resource=https://other.example/mcp",
    ]) {
      const res = await oauth.request("/authorize?" + query.toString() + suffix, {}, env);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_target" });
    }
    const res = await oauth.request(
      "/authorize?" + query.toString() + "&resource=https://streamist.example/mcp",
      {},
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/login?");
  });
  it("rejects retargeting a refresh token", async () => {
    const res = await oauth.request(
      "/token",
      {
        method: "POST",
        body: new URLSearchParams({
          client_id: "streamist-mcp-http",
          grant_type: "refresh_token",
          resource: "https://other.example/mcp",
        }),
      },
      env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_target" });
  });
});

describe("MCP permissions", () => {
  const mcp = client("streamist-mcp-http");

  it("asks agents for read access and playback unless they request more", () => {
    expect(requestedScope(mcp, undefined)).toBe(
      "account:read library:read playback offline_access",
    );
    expect(requestedScope(mcp, "library:read library:write uploads")).toBe(
      "library:read library:write uploads offline_access",
    );
    expect(requestedScope(mcp, "account:write library:read")).toBeNull();
  });

  it("grants agents what the account holder chose, never more than requested", () => {
    const full = "account:read library:read library:write playback uploads offline_access";
    expect(consentScope(mcp, full, undefined)).toBe(
      "account:read library:read playback offline_access",
    );
    expect(consentScope(mcp, full, ["library:write", "uploads"])).toBe(
      "library:read library:write uploads offline_access",
    );
    expect(consentScope(mcp, "library:read offline_access", ["library:write"])).toBeNull();
    expect(consentScope(mcp, full, [])).toBeNull();
  });

  it("starts agents from their default scopes and gives apps the whole request", () => {
    const full = "account:read library:read library:write playback uploads offline_access";
    expect(consentChoices(mcp, full)).toEqual({
      scopes: ["account:read", "library:read", "library:write", "playback", "uploads"],
      suggested: ["account:read", "library:read", "playback"],
    });
    const windows = client("streamist-windows");
    expect(consentScope(windows, full, [])).toBe(full);
  });
});
