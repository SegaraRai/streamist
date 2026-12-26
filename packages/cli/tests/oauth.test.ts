import { createHash } from "node:crypto";
import { hostname } from "node:os";

import { expect, it } from "vite-plus/test";

import { browserSession } from "../src/auth/oauth.ts";

it("checks callback state, uses PKCE and serializes concurrent refreshes", async () => {
  const grants: URLSearchParams[] = [];
  const session = browserSession(new URL("https://streamist.example"), async (input, init) => {
    expect(new Request(input).url).toBe("https://streamist.example/oauth/token");
    if (!(init?.body instanceof URLSearchParams)) {
      throw new Error("Missing OAuth fields");
    }
    grants.push(init.body);
    return Response.json({
      access_token: String(grants.length).repeat(43),
      refresh_token: "r".repeat(64),
      expires_in: grants.length === 1 ? 10 : 600,
    });
  });
  await expect(session.access()).rejects.toThrow("login");
  const { authorizationUrl } = await session.login();
  const link = new URL(authorizationUrl!);
  expect(link.searchParams.get("client_id")).toBe("streamist-cli");
  expect(hostname()).toContain(link.searchParams.get("device_name")!);
  const callback = new URL(link.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "example");
  expect((await fetch(callback)).status).toBe(400);
  expect(grants).toHaveLength(0);
  callback.searchParams.set("state", link.searchParams.get("state")!);
  expect((await fetch(callback)).status).toBe(200);
  expect(createHash("sha256").update(grants[0]!.get("code_verifier")!).digest("base64url")).toBe(
    link.searchParams.get("code_challenge"),
  );
  expect(await session.login()).toEqual({ connected: true });
  expect(await Promise.all([session.access(), session.access()])).toEqual([
    "2".repeat(43),
    "2".repeat(43),
  ]);
  expect(grants.map((g) => g.get("grant_type"))).toEqual(["authorization_code", "refresh_token"]);
});

it("offers the sign-in link until the browser returns", async () => {
  const session = browserSession(new URL("https://streamist.example"), async () =>
    Response.json({
      access_token: "a".repeat(43),
      refresh_token: "r".repeat(64),
      expires_in: 600,
    }),
  );
  let offered: AbortSignal | undefined;
  const pair = await session.authorize((url, signal) => {
    offered = signal;
    expect(signal.aborted).toBe(false);
    const link = new URL(url);
    const callback = new URL(link.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "example");
    callback.searchParams.set("state", link.searchParams.get("state")!);
    void fetch(callback, {
      redirect: "manual",
    });
  });
  expect(pair.access_token).toBe("a".repeat(43));
  expect(offered?.aborted).toBe(true);
});

it("exchanges a pasted code for the server's own page", async () => {
  const code = "c".repeat(43);
  const requests: { url: URL; init: RequestInit | undefined }[] = [];
  const session = browserSession(new URL("https://streamist.example"), async (input, init) => {
    const url = new URL(new Request(input).url);
    requests.push({ url, init });
    return url.pathname === "/oauth/authorize"
      ? new Response(null, { status: 302, headers: { location: "/login" } })
      : Response.json({
          access_token: "a".repeat(43),
          refresh_token: "r".repeat(64),
          expires_in: 600,
        });
  });
  let shown: URL | undefined;
  await session.authorizeWithCode(async (url) => {
    shown = new URL(url);
    return code;
  });
  expect(await session.access()).toBe("a".repeat(43));
  expect(requests[0]!.url.href).toBe(shown!.href);
  expect(requests[0]!.init?.redirect).toBe("manual");
  const redirect = "https://streamist.example/oauth/code";
  expect(shown!.searchParams.get("redirect_uri")).toBe(redirect);
  const grant = requests[1]!.init?.body as URLSearchParams;
  expect(grant.get("redirect_uri")).toBe(redirect);
  expect(grant.get("code")).toBe(code);
  expect(createHash("sha256").update(grant.get("code_verifier")!).digest("base64url")).toBe(
    shown!.searchParams.get("code_challenge"),
  );
});

it.each([
  [400, "Update it"],
  [503, "HTTP 503"],
])("asks for no code when the server answers %i", async (status, message) => {
  const session = browserSession(
    new URL("https://streamist.example"),
    async () => new Response(null, { status }),
  );
  let asked = false;
  await expect(
    session.authorizeWithCode(async () => {
      asked = true;
      return "";
    }),
  ).rejects.toThrow(message);
  expect(asked).toBe(false);
});

it("sends the browser to the server's page for how the sign-in ended", async () => {
  /** Signs in against a server with or without the page, and returns what the browser gets. */
  const end = async (answer: Record<string, string>, { page = true, token = 200 } = {}) => {
    const session = browserSession(new URL("https://streamist.example"), async (input) => {
      const { pathname } = new URL(new Request(input).url);
      if (pathname === "/oauth/done") {
        return new Response(null, { status: page ? 200 : 404 });
      }
      return token === 200
        ? Response.json({
            access_token: "a".repeat(43),
            refresh_token: "r".repeat(64),
            expires_in: 600,
          })
        : new Response(null, { status: token });
    });
    const link = new URL((await session.login()).authorizationUrl!);
    const callback = new URL(link.searchParams.get("redirect_uri")!);
    callback.search = new URLSearchParams({
      ...answer,
      state: link.searchParams.get("state")!,
    }).toString();
    const response = await fetch(callback, { redirect: "manual" });
    return response.headers.get("location") ?? response.status;
  };
  const done = "https://streamist.example/oauth/done?result=";
  expect(await end({ code: "example" })).toBe(`${done}connected`);
  expect(await end({ code: "example" }, { token: 400 })).toBe(`${done}failed`);
  expect(await end({ error: "access_denied" })).toBe(`${done}declined`);
  expect(await end({ error: "invalid_scope" })).toBe(`${done}failed`);
  // An older server lacks the page.
  expect(await end({ code: "example" }, { page: false })).toBe(200);
  expect(await end({ error: "access_denied" }, { page: false })).toBe(403);
});
