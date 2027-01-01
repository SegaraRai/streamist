import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect, it } from "vite-plus/test";

import { withFileLock } from "./lock.ts";
import { browserSession, type StoredAccess, type TokenStore } from "./oauth.ts";

/** One account's keyring entries, shared by sessions the way processes share the keyring. */
function memoryStore(lockPath: string, refresh: string, access?: StoredAccess) {
  const state = { refresh, access };
  const store: TokenStore = {
    exclusive: (task) => withFileLock(lockPath, task),
    refreshToken: async () => state.refresh,
    access: async () => state.access,
    async save(refreshToken, current) {
      state.refresh = refreshToken;
      state.access = current;
    },
  };
  return { state, store };
}

/** A token endpoint that rotates refresh tokens and fails on reuse, as the server does. */
function rotatingServer(first: string, expiresIn = 600) {
  const live = new Set([first]);
  const refreshed: string[] = [];
  let issued = 0;
  const transport: typeof fetch = async (url, init) => {
    expect(new Request(url).url).toBe("https://test.example/oauth/token");
    expect(init?.redirect).toBe("error");
    const body = init?.body as URLSearchParams;
    const token = body.get("refresh_token")!;
    refreshed.push(token);
    // Hold the request open so that concurrent callers would overlap.
    await sleep(50);
    if (!live.delete(token)) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    issued += 1;
    const next = String(issued % 10).repeat(64);
    live.add(next);
    return Response.json({
      access_token: String(issued % 10).repeat(43),
      refresh_token: next,
      expires_in: expiresIn,
    });
  };
  return { transport, refreshed };
}

async function withDirectory(task: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "streamist-oauth-"));
  try {
    await task(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it("rotates credentials on resume and rejects redirects", async () => {
  await withDirectory(async (dir) => {
    const { state, store } = memoryStore(join(dir, "a.lock"), "c".repeat(64));
    const server = rotatingServer("c".repeat(64));
    const session = browserSession(new URL("https://test.example"), server.transport, store);
    await session.resume();
    expect(await session.access()).toBe("1".repeat(43));
    expect(state.refresh).toBe("1".repeat(64));
    expect(state.access?.token).toBe("1".repeat(43));
  });
});

it("keeps the sign-in when the server fails to renew it", async () => {
  await withDirectory(async (dir) => {
    const { state, store } = memoryStore(join(dir, "a.lock"), "c".repeat(64));
    const failing: typeof fetch = async () =>
      Response.json(
        {
          error: "temporarily_unavailable",
        },
        {
          status: 503,
        },
      );
    const session = browserSession(new URL("https://test.example"), failing, store);
    await expect(session.resume()).rejects.toThrow("HTTP 503. Try again.");
    expect(state.refresh).toBe("c".repeat(64));
  });
});

it("renews again after a renewal that the server never answered", async () => {
  await withDirectory(async (dir) => {
    const { state, store } = memoryStore(join(dir, "a.lock"), "c".repeat(64));
    const server = rotatingServer("c".repeat(64), 1);
    let online = true;
    const transport: typeof fetch = async (...request) => {
      if (!online) {
        throw new TypeError("fetch failed");
      }
      return server.transport(...request);
    };
    const session = browserSession(new URL("https://test.example"), transport, store);
    await session.resume();
    online = false;
    await expect(session.access()).rejects.toThrow("fetch failed");
    expect(state.refresh).toBe("1".repeat(64));
    online = true;
    expect(await session.access()).toBe("2".repeat(43));
  });
});

it("lets concurrent sessions of one account refresh once and reuse the access token", async () => {
  await withDirectory(async (dir) => {
    const { state, store } = memoryStore(join(dir, "a.lock"), "c".repeat(64));
    const server = rotatingServer("c".repeat(64));
    const sessions = [1, 2, 3, 4].map(() =>
      browserSession(new URL("https://test.example"), server.transport, store),
    );
    await Promise.all(sessions.map((session) => session.resume()));
    expect(await Promise.all(sessions.map((session) => session.access()))).toEqual(
      Array.from({ length: 4 }, () => "1".repeat(43)),
    );
    expect(server.refreshed).toEqual(["c".repeat(64)]);
    expect(state.refresh).toBe("1".repeat(64));
  });
});

it("refreshes with the latest stored token when access tokens expire concurrently", async () => {
  await withDirectory(async (dir) => {
    // Every access token is already inside the expiry margin, so each session must refresh.
    const { state, store } = memoryStore(join(dir, "a.lock"), "c".repeat(64));
    const server = rotatingServer("c".repeat(64), 1);
    const sessions = [1, 2].map(() =>
      browserSession(new URL("https://test.example"), server.transport, store),
    );
    await Promise.all(sessions.map((session) => session.resume()));
    await Promise.all(sessions.map((session) => session.access()));
    // Each refresh used the token the previous one stored; none was used twice.
    expect(new Set(server.refreshed).size).toBe(server.refreshed.length);
    expect(server.refreshed[0]).toBe("c".repeat(64));
    expect(state.refresh).toBe(String(server.refreshed.length).repeat(64));
  });
});

it("reports a store without a refresh token as signed out", async () => {
  await withDirectory(async (dir) => {
    const { state, store } = memoryStore(join(dir, "a.lock"), "");
    delete (state as { refresh?: string }).refresh;
    const session = browserSession(new URL("https://test.example"), fetch, store);
    await expect(session.resume()).rejects.toThrow("Signed out");
  });
});
