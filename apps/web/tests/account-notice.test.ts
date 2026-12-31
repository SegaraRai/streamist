import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";
import { AppState } from "#lib/state.svelte.ts";

// Mocked because its style modules are not resolved in cached test runs.
vi.mock("#lib/playback/full-player.ts", () => ({
  WIDE_PLAYER_QUERY: "",
}));

const NOW = "2026-01-01T00:00:00.000Z";
const USER = "0197a3a6-6f6c-7000-8000-000000000001";
const OWNER = "0197a3a6-6f6c-7000-8000-000000000002";

const user = (displayName: string) => ({
  id: USER,
  username: "owner",
  displayName,
  locale: "en",
  localeSetting: "auto",
  createdAt: NOW,
  updatedAt: NOW,
  revision: 0,
});

const profile = (id: string, name: string, kind: "owner" | "managed") => ({
  id,
  name,
  kind,
  defaultVisibility: "visible" as const,
  policyRevision: 0,
  createdAt: NOW,
  updatedAt: NOW,
});

let answers: Record<string, unknown>;

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const [, data] = Object.entries(answers).find(([path]) => url.endsWith(path)) ?? [];
      return data ? Response.json({ ok: true, data }) : Response.json({}, { status: 500 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function open() {
  const app = new AppState(
    new ClientContext({
      account: null,
      profile: null,
      prefix: "",
    }),
  );
  app.user = user("Before") as unknown as AppState["user"];
  app.profiles = [profile(OWNER, "Before", "owner")];
  app.activeProfileId = OWNER;
  app.loaded = true;
  const outdate = vi.fn();
  app.account.follow({ outdate });
  return { app, outdate };
}

it("reads the account, its profiles, and what pages show of it again once told", async () => {
  const kids = profile("0197a3a6-6f6c-7000-8000-000000000003", "Kids", "managed");
  answers = {
    "/session": {
      user: user("After"),
      revision: 0,
      instanceOwner: true,
      serverVersion: "1.0.0",
    },
    "/manage/profiles": {
      profiles: [profile(OWNER, "After", "owner"), kids],
      activeProfileId: OWNER,
    },
  };
  const { app, outdate } = open();
  app.noticed({ type: "account" });
  expect(outdate).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(app.user?.displayName).toBe("After"));
  expect(app.serverVersion).toBe("1.0.0");
  expect(app.profiles.map(({ name }) => name)).toEqual(["After", "Kids"]);
});

it("keeps what it shows while the account cannot be read", async () => {
  answers = {};
  const { app } = open();
  app.noticed({ type: "account" });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await Promise.resolve();
  expect(app.user?.displayName).toBe("Before");
  expect(app.profiles).toHaveLength(1);
});
