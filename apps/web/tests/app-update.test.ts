import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";
import { AppState } from "#lib/state.svelte.ts";
import { checkForUpdate } from "#platform/client";

// Mocked because its style modules are not resolved in cached test runs.
vi.mock("#lib/playback/full-player.ts", () => ({
  WIDE_PLAYER_QUERY: "",
}));

vi.mock("#platform/client", async (original) => ({
  ...(await original<object>()),
  checkForUpdate: vi.fn(),
}));

const NOW = "2026-01-01T00:00:00.000Z";

const user = {
  id: "0197a3a6-6f6c-7000-8000-000000000001",
  username: "owner",
  displayName: "Owner",
  locale: "en",
  localeSetting: "auto",
  createdAt: NOW,
  updatedAt: NOW,
  revision: 0,
};

/** The version the server answers with, or null while it cannot be reached. */
let running: string | null;

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (running === null) {
        throw new TypeError("Failed to fetch");
      }
      return Response.json({
        ok: true,
        data: { user, revision: 0, instanceOwner: true, serverVersion: running },
      });
    }),
  );
  vi.mocked(checkForUpdate).mockResolvedValue({ version: "0.6.0", installs: true, reopens: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open() {
  const app = new AppState(new ClientContext({ account: null, profile: null, prefix: "" }));
  app.user = user as unknown as AppState["user"];
  app.serverVersion = "0.5.0";
  return app;
}

it("notices that the server was updated when it looks for updates again", async () => {
  running = "0.5.0";
  const app = open();
  await app.update.check();
  expect(app.serverBehindUpdate).toBe(true);

  running = "0.6.0";
  await app.update.check();
  expect(app.serverVersion).toBe("0.6.0");
  expect(app.serverBehindUpdate).toBe(false);
});

it("finds updates while the server cannot be reached, and keeps its known version", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  running = null;
  const app = open();
  await app.update.check();
  expect(app.update.available?.version).toBe("0.6.0");
  expect(app.serverVersion).toBe("0.5.0");
});

it("reads the version of the server even if looking for a release fails", async () => {
  vi.mocked(checkForUpdate).mockRejectedValue(new Error("offline"));
  running = "0.6.0";
  const app = open();
  await expect(app.update.check()).rejects.toThrow("offline");
  await vi.waitFor(() => expect(app.serverVersion).toBe("0.6.0"));
  expect(app.update.checking).toBe(false);
});
