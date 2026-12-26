import { describe, expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import {
  clientById,
  consentChoices,
  consentScope,
  oauth,
  requestedScope,
  scopeForAccount,
  validRedirectUri,
  type NativeClient,
} from "./oauth.ts";

const origin = "https://streamist.example";
const client = (id: NativeClient["id"]) => clientById(id)!;

describe("native OAuth client policy", () => {
  const windows = client("streamist-windows");
  const android = client("streamist-android");
  const androidDebug = client("streamist-android-debug");

  it("accepts only ephemeral loopback redirects for Windows", () => {
    expect(validRedirectUri(windows, "http://127.0.0.1:49152/oauth/callback", origin)).toBe(true);
    expect(validRedirectUri(windows, "http://localhost:49152/oauth/callback", origin)).toBe(false);
    expect(validRedirectUri(windows, "https://127.0.0.1:49152/oauth/callback", origin)).toBe(false);
    expect(validRedirectUri(windows, "http://127.0.0.1:49152/other", origin)).toBe(false);
  });

  it("accepts only the release scheme, on any instance", () => {
    expect(validRedirectUri(android, "app.streamist.player:/oauth/callback", origin)).toBe(true);
    expect(
      validRedirectUri(android, "app.streamist.player://evil.example/oauth/callback", origin),
    ).toBe(false);
    // App Links were retired: a released app cannot verify the host of every instance.
    expect(
      validRedirectUri(android, "https://streamist.app/oauth/native/android/callback", origin),
    ).toBe(false);
    expect(
      validRedirectUri(android, "https://evil.example/oauth/native/android/callback", origin),
    ).toBe(false);
  });

  it("no longer accepts the retired staging package", () => {
    expect(validRedirectUri(android, "app.streamist.player.staging:/oauth/callback", origin)).toBe(
      false,
    );
    expect(
      validRedirectUri(androidDebug, "app.streamist.player.staging.debug:/oauth/callback", origin),
    ).toBe(false);
  });

  it("isolates the Android debug client on its custom scheme", () => {
    expect(
      validRedirectUri(androidDebug, "app.streamist.player.debug:/oauth/callback", origin),
    ).toBe(true);
    expect(
      validRedirectUri(androidDebug, "https://streamist.app/oauth/native/android/callback", origin),
    ).toBe(false);
    expect(validRedirectUri(android, "app.streamist.player.debug:/oauth/callback", origin)).toBe(
      false,
    );
  });

  it("shows a code to copy on this instance's own page, for the CLI only", () => {
    const cli = client("streamist-cli");
    expect(validRedirectUri(cli, "https://streamist.example/oauth/code", origin)).toBe(true);
    expect(validRedirectUri(cli, "http://127.0.0.1:49152/oauth/callback", origin)).toBe(true);
    for (const uri of [
      "https://evil.example/oauth/code",
      "http://streamist.example/oauth/code",
      "https://streamist.example/oauth/code?next=x",
      "https://streamist.example/oauth/code/",
      "https://streamist.example/oauth/code#x",
      "https://user@streamist.example/oauth/code",
    ]) {
      expect(validRedirectUri(cli, uri, origin), uri).toBe(false);
    }
    for (const id of ["streamist-windows", "streamist-android", "streamist-mcp-http"] as const) {
      expect(validRedirectUri(client(id), "https://streamist.example/oauth/code", origin)).toBe(
        false,
      );
    }
  });

  it("adds what each client requires and refuses unknown scopes", () => {
    expect(requestedScope(windows, undefined)).toBe(
      "account:write history:read library:read library:write members:read members:write playback signins:read signins:write uploads offline_access",
    );
    expect(requestedScope(client("streamist-cli"), undefined)).toBe(
      "library:read library:write playback uploads offline_access",
    );
    // account:read is gone: every token reads who it signs in as.
    expect(requestedScope(client("streamist-cli"), "library:read account:read")).toBeNull();
    // The apps require every scope, whatever a request names.
    expect(requestedScope(windows, "offline_access library:read")).toBe(
      "account:write history:read library:read library:write members:read members:write playback signins:read signins:write uploads offline_access",
    );
    expect(requestedScope(windows, "library offline_access")).toBeNull();
    expect(requestedScope(client("streamist-mcp-http"), "offline_access")).toBe(
      "library:read offline_access",
    );
  });
});

describe("refusing an authorization request", () => {
  const ask = (query: Record<string, string>, env: Partial<Env> = {}, accept = "text/html,*/*") =>
    oauth.request(
      `/authorize?${new URLSearchParams(query).toString()}`,
      { headers: { accept } },
      {
        APP_ORIGIN: "https://streamist.example",
        ...env,
      },
    );

  it("sends a browser to a page that says why", async () => {
    const unknown = await ask({
      client_id: "<b>who</b>",
      redirect_uri: "https://agent.example/cb",
    });
    expect(unknown.status).toBe(302);
    expect(unknown.headers.get("location")).toBe(
      "https://streamist.example/oauth/error?problem=unknown_client&redirect=agent.example",
    );
    const elsewhere = await ask({
      client_id: "streamist-cli",
      redirect_uri: "https://agent.example/cb",
    });
    expect(elsewhere.headers.get("location")).toBe(
      "https://streamist.example/oauth/error?problem=redirect_uri&client=streamist-cli&redirect=agent.example",
    );
  });

  it("does so when there were too many requests", async () => {
    const RATE_LIMIT_PUBLIC = { limit: async () => ({ success: false }) } as never;
    const limited = await ask({ client_id: "streamist-cli" }, { RATE_LIMIT_PUBLIC });
    expect(limited.headers.get("location")).toContain("/oauth/error?problem=rate_limited");
    expect((await ask({ client_id: "streamist-cli" }, { RATE_LIMIT_PUBLIC }, "*/*")).status).toBe(
      429,
    );
  });

  it("answers a program with the error", async () => {
    const response = await ask({ client_id: "who" }, {}, "*/*");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_request" });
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
      expect(res.status).toBe(302);
      const returned = new URL(res.headers.get("location")!);
      expect(returned.host).toBe("127.0.0.1:5000");
      expect(returned.searchParams.get("error")).toBe("invalid_target");
      expect(returned.searchParams.get("state")).toBe("opaque");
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
    expect(requestedScope(mcp, undefined)).toBe("library:read playback offline_access");
    expect(requestedScope(mcp, "library:read library:write uploads")).toBe(
      "library:read library:write uploads offline_access",
    );
    expect(requestedScope(mcp, "account:read library:read")).toBeNull();
    expect(requestedScope(mcp, "signins:write")).toBe("library:read signins:write offline_access");
  });

  it("adds the scopes a client cannot work without to every request", () => {
    expect(requestedScope(mcp, "playback")).toBe("library:read playback offline_access");
    expect(requestedScope(client("streamist-cli"), "uploads")).toBe(
      "library:read uploads offline_access",
    );
  });

  it("grants agents what the account holder chose, never more than requested", () => {
    const full = "library:read library:write playback uploads offline_access";
    expect(consentScope(mcp, full, undefined)).toBe("library:read playback offline_access");
    expect(consentScope(mcp, full, ["library:write", "uploads"])).toBe(
      "library:read library:write uploads offline_access",
    );
    expect(consentScope(mcp, "library:read offline_access", ["library:write"])).toBe(
      "library:read offline_access",
    );
    expect(consentScope(mcp, full, [])).toBe("library:read offline_access");
    expect(consentScope(mcp, "playback offline_access", [])).toBeNull();
  });

  it("shows required scopes first and starts the rest from the default scopes", () => {
    const full =
      "account:write history:read library:read library:write members:read playback signins:read signins:write uploads offline_access";
    expect(consentChoices(mcp, full)).toEqual({
      required: ["library:read"],
      optional: [
        "library:write",
        "uploads",
        "playback",
        "history:read",
        "account:write",
        "signins:read",
        "signins:write",
        "members:read",
      ],
      suggested: ["playback"],
    });
    // Managing sign-ins brings seeing them along; editing the account details reads nothing more.
    expect(consentScope(mcp, full, ["signins:write", "account:write"])).toBe(
      "account:write library:read signins:read signins:write offline_access",
    );
  });

  it("gives apps the whole request, which they all require", () => {
    const windows = client("streamist-windows");
    const full = requestedScope(windows, undefined)!;
    expect(consentChoices(windows, full)).toMatchObject({ optional: [], suggested: [] });
    expect(consentScope(windows, full, [])).toBe(full);
  });
});

describe("member scopes", () => {
  const mcp = client("streamist-mcp-http");

  it("lets the owner grant them to agents and the CLI, unchecked at first", () => {
    for (const id of ["streamist-mcp-http", "streamist-cli"] as const) {
      const requested = requestedScope(client(id), "members:read members:write")!;
      expect(requested).toBe("library:read members:read members:write offline_access");
      expect(consentChoices(client(id), requested)).toMatchObject({
        optional: ["members:read", "members:write"],
        suggested: [],
      });
      expect(consentScope(client(id), requested, ["members:write"])).toBe(requested);
    }
    expect(requestedScope(mcp, "members:admin")).toBeNull();
  });

  it("never puts passkeys in a token", () => {
    expect(requestedScope(mcp, "library:read passkeys:write")).toBe("library:read offline_access");
    expect(requestedScope(client("streamist-windows"), undefined)).not.toContain("passkeys");
  });

  it("shows the members scopes to the instance owner only", () => {
    const scope = "library:read members:read members:write offline_access";
    expect(scopeForAccount(scope, true)).toBe(scope);
    expect(scopeForAccount(scope, false)).toBe("library:read offline_access");
  });
});
