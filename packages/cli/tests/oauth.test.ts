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
  expect((await fetch(callback, { redirect: "manual" })).status).toBe(303);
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

it("keeps a sign-in without a store through a failed renewal, but not a refused one", async () => {
  const pair = (token: string, expiresIn: number) =>
    Response.json({
      access_token: token.repeat(43),
      refresh_token: "r".repeat(64),
      expires_in: expiresIn,
    });
  const answers = [
    () => pair("a", 1),
    () => {
      throw new TypeError("fetch failed");
    },
    () => new Response(null, { status: 429 }),
    () => pair("b", 1),
    () => Response.json({ error: "invalid_grant" }, { status: 400 }),
  ];
  const session = browserSession(new URL("https://streamist.example"), async () =>
    answers.shift()!(),
  );
  await session.authorizeWithCode(async () => "c".repeat(43));
  await expect(session.access()).rejects.toThrow("fetch failed");
  await expect(session.access()).rejects.toThrow("HTTP 429");
  expect(await session.access()).toBe("b".repeat(43));
  await expect(session.access()).rejects.toThrow("Session expired");
  await expect(session.access()).rejects.toThrow("Call login");
});

it("aborts the sign-in link prompt once the browser callback arrives", async () => {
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

it("exchanges a pasted authorization code using the server's code redirect URI", async () => {
  const code = "c".repeat(43);
  const grants: URLSearchParams[] = [];
  const session = browserSession(new URL("https://streamist.example"), async (_input, init) => {
    grants.push(init?.body as URLSearchParams);
    return Response.json({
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
  const redirect = "https://streamist.example/oauth/code";
  expect(shown!.searchParams.get("redirect_uri")).toBe(redirect);
  const grant = grants[0]!;
  expect(grant.get("redirect_uri")).toBe(redirect);
  expect(grant.get("code")).toBe(code);
  expect(createHash("sha256").update(grant.get("code_verifier")!).digest("base64url")).toBe(
    shown!.searchParams.get("code_challenge"),
  );
});

it("redirects the browser to the server's sign-in result page", async () => {
  /** Runs the loopback callback flow and returns the redirect destination. */
  const end = async (answer: Record<string, string>, token = 200) => {
    const session = browserSession(new URL("https://streamist.example"), async () => {
      return token === 200
        ? Response.json({
            access_token: "a".repeat(43),
            refresh_token: "r".repeat(64),
            expires_in: 600,
          })
        : new Response(null, {
            status: token,
          });
    });
    const link = new URL((await session.login()).authorizationUrl!);
    const callback = new URL(link.searchParams.get("redirect_uri")!);
    callback.search = new URLSearchParams({
      ...answer,
      state: link.searchParams.get("state")!,
    }).toString();
    const response = await fetch(callback, {
      redirect: "manual",
    });
    return response.headers.get("location");
  };
  const done = "https://streamist.example/oauth/done?result=";
  expect(await end({ code: "example" })).toBe(`${done}connected`);
  expect(await end({ code: "example" }, 400)).toBe(`${done}failed`);
  expect(await end({ error: "access_denied" })).toBe(`${done}declined`);
  expect(await end({ error: "invalid_scope" })).toBe(`${done}failed`);
});
