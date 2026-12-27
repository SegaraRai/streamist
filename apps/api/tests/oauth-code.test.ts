import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { oauth } from "../src/auth/oauth.ts";
import type { Env } from "../src/env.ts";
import { sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

const origin = "https://music.example";
const codePage = `${origin}/oauth/code`;
const loopback = "http://127.0.0.1:49152/oauth/callback";
const verifier = "v".repeat(43);
const cookie = "streamist_session=signed-in-session-token";

const db = openAccountsDb();
const env = { APP_ORIGIN: origin, ACCOUNTS: fakeD1(db) } as unknown as Env;

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  db.exec(`
 DELETE FROM users;
 INSERT INTO users(id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
   VALUES ('u1', 'alice', 'Alice', 'u1', 1, 1, 1);
 `);
  db.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at)
     VALUES ('s1', ?, 'u1', 9000000, 1, 1)`,
  ).run(await sha256("signed-in-session-token"));
});
afterEach(() => {
  vi.useRealTimers();
});

const authorize = async (
  redirectUri: string,
  headers: Record<string, string> = {},
  more: Record<string, string> = {},
) =>
  oauth.request(
    `/authorize?${new URLSearchParams({
      client_id: "streamist-cli",
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: await sha256(verifier),
      state: "opaque",
      ...more,
    }).toString()}`,
    { headers },
    env,
  );

/** Answers a request on the consent page and returns where that sends the browser. */
async function answer(redirectUri: string, accept: boolean) {
  const asked = await authorize(redirectUri, { cookie });
  const request = new URL(asked.headers.get("location")!).searchParams.get("request")!;
  const response = await oauth.request(
    `/request/${request}/decision`,
    {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ accept }),
    },
    env,
  );
  expect(response.status).toBe(200);
  const { data } = await response.json<{ data: { redirectTo: string } }>();
  return new URL(data.redirectTo);
}

const exchange = (code: string, redirectUri: string) =>
  oauth.request(
    "/token",
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: "streamist-cli",
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    },
    env,
  );

it("allows the copyable code redirect only on the instance's own origin", async () => {
  const allowed = await authorize(codePage);
  expect(allowed.status).toBe(302);
  expect(allowed.headers.get("location")).toContain("/login?");
  const refused = await authorize("https://evil.example/oauth/code");
  expect(refused.headers.get("location")).toContain("/oauth/error?problem=redirect_uri");
});

it("passes a valid device_name hint to the consent page and ignores invalid values", async () => {
  const suggested = async (more: Record<string, string>) => {
    const asked = await authorize(loopback, { cookie }, more);
    const request = new URL(asked.headers.get("location")!).searchParams.get("request")!;
    const response = await oauth.request(`/request/${request}`, { headers: { cookie } }, env);
    const { data } = await response.json<{ data: { deviceName: string | null } }>();
    return data.deviceName;
  };
  expect(await suggested({ device_name: " 居間のPC " })).toBe("居間のPC");
  expect(await suggested({})).toBeNull();
  expect(await suggested({ device_name: " " })).toBeNull();
  expect(await suggested({ device_name: "a".repeat(81) })).toBeNull();
});

it("expires copyable CLI codes after 5 minutes and loopback codes after 90 seconds", async () => {
  for (const [redirectUri, seconds] of [
    [codePage, 300],
    [loopback, 90],
  ] as const) {
    const intime = (await answer(redirectUri, true)).searchParams.get("code")!;
    const late = (await answer(redirectUri, true)).searchParams.get("code")!;
    vi.advanceTimersByTime((seconds - 1) * 1_000);
    expect((await exchange(intime, redirectUri)).status).toBe(200);
    // Single use, however long it lasts.
    expect((await exchange(intime, redirectUri)).status).toBe(400);
    vi.advanceTimersByTime(1_000);
    expect((await exchange(late, redirectUri)).status).toBe(400);
  }
});

it("redirects with code or access_denied to the instance code page and binds code to redirect_uri", async () => {
  const accepted = await answer(codePage, true);
  expect(accepted.origin + accepted.pathname).toBe(codePage);
  expect(accepted.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  // A code for one redirect address is no good for another.
  expect((await exchange(accepted.searchParams.get("code")!, loopback)).status).toBe(400);
  const refused = await answer(codePage, false);
  expect(refused.searchParams.get("error")).toBe("access_denied");
  expect(refused.searchParams.has("code")).toBe(false);
});
