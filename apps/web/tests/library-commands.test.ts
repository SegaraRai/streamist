import { beforeEach, expect, it, vi } from "vite-plus/test";

import { flushLibraryCommands } from "../src/lib/api";
import { ClientContext } from "../src/lib/client-context.svelte";

const queue = new Map<string, { commandId: string; createdAt: string }>();

vi.mock("$app/env", async (original) => ({ ...(await original<object>()), browser: true }));
vi.mock("#lib/offline/db.ts", () => ({
  databaseFor: () => ({
    commands: {
      orderBy: () => ({
        toArray: async () =>
          [...queue.values()].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
      }),
      delete: async (id: string) => void queue.delete(id),
    },
    state: { get: async () => ({ revision: 1 }) },
  }),
}));

const client = new ClientContext({ account: null, profile: null, prefix: "" });
const ids = [1, 2, 3].map((n) => `019fb612-839d-7704-b54e-e95567e5380${String(n)}`);

/** Serves the API: `answer` replies to each change, and every request is recorded. */
function serve(answer: (commandId: string) => Response | Promise<Response>): string[] {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/library/sync")) {
        requests.push("sync");
        return Response.json({
          ok: true,
          data: { mode: "delta", entities: [], deleted: [], revision: 1, changed: false },
        });
      }
      const { commandId } = JSON.parse(init?.body as string) as { commandId: string };
      requests.push(commandId);
      return answer(commandId);
    }),
  );
  return requests;
}

const receipt = (commandId: string, outcome: string, errorCode: string | null = null) =>
  Response.json({ ok: true, data: { commandId, outcome, revision: 1, eventIds: [], errorCode } });
const unreadable = () => Response.json({ error: { errors: [] } }, { status: 400 });

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal("navigator", { onLine: true });
  queue.clear();
  for (const [index, commandId] of ids.entries()) {
    queue.set(commandId, { commandId, createdAt: `2026-01-0${String(index + 1)}` });
  }
});

it("drops a change the server cannot read and still sends the rest and syncs", async () => {
  const requests = serve((id) => (id === ids[0] ? unreadable() : receipt(id, "applied")));

  await expect(flushLibraryCommands(client, "user")).rejects.toThrow();
  expect(requests).toEqual([...ids, "sync"]);
  expect(queue.size).toBe(0);

  await expect(flushLibraryCommands(client, "user")).resolves.toBe(0);
});

it("drops a rejected change and still sends the rest", async () => {
  const requests = serve((id) =>
    id === ids[1] ? receipt(id, "rejected", "not_found") : receipt(id, "applied"),
  );

  await expect(flushLibraryCommands(client, "user")).rejects.toThrow();
  expect(requests).toEqual([...ids, "sync"]);
  expect(queue.size).toBe(0);
});

it("keeps changes queued when the server fails or is away", async () => {
  serve(() => new Response(null, { status: 503 }));
  await expect(flushLibraryCommands(client, "user")).rejects.toThrow();
  expect(queue.size).toBe(3);

  serve(() => Promise.reject(new TypeError("offline")));
  await expect(flushLibraryCommands(client, "user")).rejects.toThrow(TypeError);
  expect(queue.size).toBe(3);
});

it("tells about a refused change even if the connection is lost afterwards", async () => {
  serve((id) => (id === ids[0] ? unreadable() : Promise.reject(new TypeError("offline"))));

  await expect(flushLibraryCommands(client, "user")).rejects.not.toBeInstanceOf(TypeError);
  expect([...queue.keys()]).toEqual(ids.slice(1));
});
