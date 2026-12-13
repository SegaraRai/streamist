import { describe, expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import { bearerGrant } from "./auth.ts";
import { consentScope, normalizedScope, oauth, validRedirectUri } from "./oauth.ts";

describe("native OAuth client policy", () => {
  const windows = {
    id: "streamist-windows" as const,
    name: "Streamist for Windows",
    platform: "Windows" as const,
  };
  const android = {
    id: "streamist-android" as const,
    name: "Streamist for Android",
    platform: "Android" as const,
  };
  const androidDebug = {
    id: "streamist-android-debug" as const,
    name: "Streamist for Android Debug",
    platform: "Android" as const,
  };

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

  it("allows only the fixed least-privilege native scope", () => {
    expect(normalizedScope("offline_access library")).toBe("library offline_access");
    expect(normalizedScope("library")).toBeNull();
    expect(normalizedScope("library offline_access admin")).toBeNull();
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
  it("requires explicit editing consent and never expands a requested read scope", () => {
    const full = "library offline_access";
    const read = "library.read offline_access";
    const client = "streamist-mcp-http";
    expect(consentScope(client, full)).toBe(read);
    expect(consentScope(client, full, true)).toBe(read);
    expect(consentScope(client, read, false)).toBe(read);
    expect(consentScope(client, full, false)).toBe(full);
    expect(consentScope("streamist-cli", full)).toBe(full);
  });

  it("accepts a separate metadata scope only for MCP", () => {
    expect(normalizedScope("offline_access library.read", true)).toBe(
      "library.read offline_access",
    );
    expect(normalizedScope("library.read offline_access")).toBeNull();
    expect(normalizedScope("library.read library offline_access", true)).toBeNull();
  });
  it("restricts a metadata token on direct API requests as well as MCP", async () => {
    const grant = (path: string, method = "GET", scope = "library.read offline_access") => {
      const env = {
        ACCOUNTS: {
          prepare: () => ({
            bind: () => ({
              first: async () => ({ scope, client_id: "streamist-mcp-http", id: "owner" }),
            }),
          }),
        },
      } as unknown as Env;
      return bearerGrant(
        new Request("https://streamist.example" + path, {
          method,
          headers: { Authorization: "Bearer " + "a".repeat(43) },
        }),
        env,
        path === "/mcp",
      );
    };
    expect(await grant("/mcp", "POST")).toMatchObject({ edit: false });
    expect(await grant("/mcp", "POST", "library offline_access")).toMatchObject({ edit: true });
    for (const path of [
      "/api/library/snapshot",
      "/api/library/jobs?limit=2",
      "/api/manage/library/artist-merge-preview",
    ]) {
      expect(await grant(path)).toMatchObject({ edit: false });
      expect(await grant(path, "POST")).toBeNull();
    }
    for (const path of [
      "/api/manage/library/commands",
      "/api/uploads",
      "/api/library/mutations",
      "/api/manage/account/profile",
    ]) {
      expect(await grant(path, "POST")).toBeNull();
      expect(await grant(path)).toBeNull();
    }
    expect(await grant("/mcp", "POST", "unknown")).toBeNull();
  });
});
