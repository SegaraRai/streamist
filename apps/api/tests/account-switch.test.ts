import { randomUUIDv7 } from "node:crypto";

import { ACCOUNT_CHANGED, USER_HEADER } from "@streamist/core/primitives";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import { ok } from "../src/library/result.ts";
import { sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

vi.mock("cloudflare:workers", () => ({ DurableObject: Object, WorkflowEntrypoint: Object }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

const ALICE = randomUUIDv7();
const BOB = randomUUIDv7();

let db: ReturnType<typeof openAccountsDb>;
let background: Promise<unknown>[];
const recordPlays = vi.fn(async () => ok(null));
const closeConnections = vi.fn(async (_library: string, _credential: string) => {});

/** Opens an instance where each account has a browser session named after its library. */
beforeEach(async () => {
  db = openAccountsDb();
  background = [];
  const now = Date.now();
  for (const [id, name] of [
    [ALICE, "alice"],
    [BOB, "bob"],
  ] as const) {
    db.prepare(
      `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, name, name, name, now, now);
    db.prepare(
      `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(`${name}-session`, await sha256(name), id, now + 86_400_000, now, now);
  }
});

afterEach(() => {
  db.close();
  vi.clearAllMocks();
});

/** Sends a request with the cookie of the account `signedIn`, from a page of `pageUser`. */
async function send(signedIn: string, pageUser: string | null, path: string, body?: unknown) {
  const env = {
    APP_ORIGIN: "https://music.example",
    STAGE: "production",
    ACCOUNTS: fakeD1(db),
    LIBRARIES: {
      getByName: (name: string) => ({
        announce: async () => {},
        countRequest: async () => 1,
        recordPlays,
        closeConnections: (credential: string) => closeConnections(name, credential),
      }),
    },
  } as unknown as Env;
  const response = await app.request(
    `https://music.example/api${path}`,
    {
      method: "POST",
      headers: {
        cookie: `streamist_session=${signedIn}`,
        origin: "https://music.example",
        "content-type": "application/json",
        ...(pageUser && { [USER_HEADER]: pageUser }),
      },
      body: JSON.stringify(body ?? {}),
    },
    env,
    {
      waitUntil: (work) => void background.push(work),
      passThroughOnException() {},
      props: {},
    },
  );
  await Promise.all(background);
  return response;
}

const sessions = () =>
  db
    .prepare("SELECT id FROM sessions ORDER BY id")
    .all()
    .map(({ id }) => id);

const play = {
  id: "play-1",
  playId: "play-1",
};

it("keeps what a page of another account sends out of the account signed in now", async () => {
  const refused = await send("bob", ALICE, "/plays", { plays: [play] });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: ACCOUNT_CHANGED } });
  expect(recordPlays).not.toHaveBeenCalled();
});

it("accepts requests of the account's own pages, and of clients that name no user", async () => {
  expect((await send("bob", BOB, "/plays", { plays: [] })).status).not.toBe(409);
  expect((await send("bob", null, "/plays", { plays: [] })).status).not.toBe(409);
});

it("does not sign out an account from a page of another", async () => {
  expect((await send("bob", ALICE, "/auth/logout")).status).toBe(409);
  expect(sessions()).toEqual(["alice-session", "bob-session"]);
  expect(closeConnections).not.toHaveBeenCalled();
});

it("closes the playback connections of a session and forgets its profile on signing out", async () => {
  const response = await send("bob", BOB, "/auth/logout");
  expect(response.status).toBe(204);
  expect(sessions()).toEqual(["alice-session"]);
  expect(closeConnections).toHaveBeenCalledExactlyOnceWith("bob", "session:bob-session");
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(2);
  expect(cookies[0]).toMatch(/^streamist_session=;.*Max-Age=0$/u);
  expect(cookies[1]).toMatch(/^streamist_profile=;.*Max-Age=0$/u);
});
