import { ACCOUNT_CHANGED, USER_HEADER } from "@streamist/core/primitives";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { rememberSession, watchSignIn } from "#lib/api.ts";
import { ClientContext } from "#lib/client-context.svelte.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const ALICE = "0197a3a6-6f6c-7000-8000-000000000001";
const BOB = "0197a3a6-6f6c-7000-8000-000000000002";

const reload = vi.fn();
let stored: Map<string, string>;
let tellStorage: (event: { storageArea: unknown; key: string }) => void;

beforeEach(() => {
  stored = new Map();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("window", {
    addEventListener: (_type: string, listener: typeof tellStorage) => {
      tellStorage = listener;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  reload.mockClear();
});

function pageOf(
  user: string | null,
  scope: { account: string | null; profile?: null } = { account: null },
) {
  const client = new ClientContext({ profile: undefined, prefix: "", ...scope });
  client.signedInUser = () => user;
  return client;
}

function answer(response: Response) {
  const send = vi.fn(async (_url: string, _init: RequestInit) => response);
  vi.stubGlobal("fetch", send);
  return () => new Headers(send.mock.calls[0]![1].headers);
}

it("names the page's user in requests of a browser, besides their own headers", async () => {
  const headers = answer(Response.json({ ok: true }));
  await pageOf(ALICE).api.request("/plays", { headers: { "content-type": "application/json" } });
  expect(headers().get(USER_HEADER)).toBe(ALICE);
  expect(headers().get("content-type")).toBe("application/json");
  expect(headers().get("x-streamist-profile")).toBe("owner");
  expect(reload).not.toHaveBeenCalled();
});

it("names no user before signing in, nor in the native apps", async () => {
  for (const client of [pageOf(null), pageOf(ALICE, { account: "a", profile: null })]) {
    const headers = answer(Response.json({ ok: true }));
    await client.api.request("/session");
    expect(headers().has(USER_HEADER)).toBe(false);
  }
});

it("reloads once the browser is signed in to another account, but not on other conflicts", async () => {
  const refusal = (code: string) => Response.json({ error: { code } }, { status: 409 });
  answer(refusal("edit_conflict"));
  await pageOf(ALICE).api.request("/plays");
  expect(reload).not.toHaveBeenCalled();
  answer(refusal(ACCOUNT_CHANGED));
  const response = await pageOf(ALICE).api.request("/plays");
  expect(reload).toHaveBeenCalledOnce();
  // The caller still reads the answer, and keeps what was not accepted.
  expect(await response.json()).toMatchObject({ error: { code: ACCOUNT_CHANGED } });
});

it("notices when another tab signs out or signs in to another account", () => {
  const client = pageOf(ALICE);
  const changed = vi.fn();
  const session = (id: string) =>
    ({
      user: {
        id,
        username: "name",
        displayName: "Name",
        locale: "en",
        localeSetting: "auto",
        createdAt: NOW,
        updatedAt: NOW,
        revision: 0,
      },
      revision: 0,
      instanceOwner: false,
      serverVersion: "1.0.0",
    }) as unknown as Parameters<typeof rememberSession>[1];
  watchSignIn(client, ALICE, changed);
  const tell = () => {
    tellStorage({ storageArea: localStorage, key: "streamist:last-session" });
  };
  rememberSession(client, session(ALICE));
  tell();
  expect(changed).not.toHaveBeenCalled();
  rememberSession(client, session(BOB));
  tell();
  expect(changed).toHaveBeenCalledTimes(1);
  stored.clear();
  tell();
  expect(changed).toHaveBeenCalledTimes(2);
});
