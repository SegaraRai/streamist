import { createHash } from "node:crypto";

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
    void fetch(callback);
  });
  expect(pair.access_token).toBe("a".repeat(43));
  expect(offered?.aborted).toBe(true);
});
