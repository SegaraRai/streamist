import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";

// Only the routes are under test; the runtime classes they import are never constructed.
vi.mock("cloudflare:workers", () => ({ DurableObject: Object, WorkflowEntrypoint: Object }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

const OWNER_PROFILE_ID = "019b2b6c-0000-7000-8000-000000000001";
const KIDS_PROFILE_ID = "019b2b6c-0000-7000-8000-000000000002";

/** An instance with one account whose hubs record what reaches them, each on its own. */
function instance() {
  const tokenRow = {
    id: "user",
    username: "owner",
    display_name: "Owner",
    locale: "en",
    created_at: 0,
    updated_at: 0,
    durable_object_name: "library-1",
    is_owner: 1,
    scope: "playback library:read offline_access",
    client_id: "streamist-cli",
    family_id: "family",
  };
  const bound = {
    first: async () => tokenRow,
    all: async () => ({
      results: [tokenRow],
    }),
    run: async () => ({}),
  };
  const hubs = new Map<
    string,
    {
      tickets: Set<string>;
      commands: unknown[];
      connected: string[];
    }
  >();
  const hub = (name: string) => {
    let state = hubs.get(name);
    if (!state) {
      state = {
        tickets: new Set(),
        commands: [],
        connected: [],
      };
      hubs.set(name, state);
    }
    const current = state;
    return {
      issueTicket: async () => {
        const ticket = `ticket${String(current.tickets.size)}`;
        current.tickets.add(ticket);
        return ticket;
      },
      overview: async () => ({
        hub: name,
        commands: current.commands.length,
      }),
      control: async (request: unknown) => {
        current.commands.push(request);
        return {
          error: null,
        };
      },
      fetch: async (url: URL) => {
        const ticket = url.searchParams.get("ticket") ?? "";
        if (!current.tickets.delete(ticket)) {
          return new Response(null, { status: 401 });
        }
        current.connected.push(ticket);
        return new Response(null, { status: 204 });
      },
    };
  };
  const env = {
    APP_ORIGIN: "https://streamist.example",
    ACCOUNTS: {
      batch: async () => [],
      prepare: () => ({ ...bound, bind: () => bound }),
    },
    LIBRARIES: {
      getByName: () => ({
        // The library knows which profile is the owner's.
        playbackProfile: async ({ profileId }: { profileId: string | null }) =>
          profileId === OWNER_PROFILE_ID ? null : profileId,
        hasManagedProfile: async (profileId: string) => profileId === KIDS_PROFILE_ID,
      }),
    },
    PLAYBACK: {
      getByName: hub,
    },
  } as unknown as Env;
  const request = (method: string, path: string, profile?: string) =>
    app.request(
      "https://streamist.example" + path,
      {
        method,
        headers: {
          authorization: `Bearer ${"a".repeat(43)}`,
          "content-type": "application/json",
          ...(profile ? { "x-streamist-profile": profile } : {}),
        },
        ...(method === "GET"
          ? {}
          : { body: JSON.stringify({ type: "command", command: { type: "pause" } }) }),
      },
      env,
    );
  const connect = (ticket: string) =>
    app.request(
      `https://streamist.example/api/playback/connect?ticket=${encodeURIComponent(ticket)}`,
      {
        headers: {
          upgrade: "websocket",
        },
      },
      env,
    );
  return { hubs, request, connect };
}

async function overviewOf(response: Response | Promise<Response>) {
  const body = await (await response).json<{ data: { hub: string; commands: number } }>();
  return body.data;
}

it("assigns each profile of an account its own playback hub", async () => {
  const { hubs, request } = instance();

  // The owner always routes to the account's default hub regardless of how the owner is specified.
  expect((await overviewOf(request("GET", "/api/playback"))).hub).toBe("library-1");
  expect((await overviewOf(request("GET", "/api/playback", "owner"))).hub).toBe("library-1");
  expect((await overviewOf(request("GET", "/api/playback", OWNER_PROFILE_ID))).hub).toBe(
    "library-1",
  );
  expect((await overviewOf(request("GET", "/api/playback", KIDS_PROFILE_ID))).hub).toBe(
    `library-1/${KIDS_PROFILE_ID}`,
  );

  // Commands from one profile only reach that profile's hub.
  const controlled = await overviewOf(request("POST", "/api/playback/control", KIDS_PROFILE_ID));
  expect(controlled).toEqual({
    hub: `library-1/${KIDS_PROFILE_ID}`,
    commands: 1,
  });
  expect(hubs.get("library-1")?.commands).toEqual([]);
});

it("connects a client to the playback hub for the profile in its ticket", async () => {
  const { hubs, request, connect } = instance();
  const ticketOf = async (profile?: string) => {
    const response = await request("POST", "/api/playback/tickets", profile);
    const body = await response.json<{ data: { url: string } }>();
    return new URL(body.data.url).searchParams.get("ticket") ?? "";
  };

  const owner = await ticketOf(OWNER_PROFILE_ID);
  expect(owner).toBe("user.ticket0");
  const kids = await ticketOf(KIDS_PROFILE_ID);
  expect(kids).toBe(`user.${KIDS_PROFILE_ID}.ticket0`);

  // A ticket must reference an existing managed profile (or none for the owner); invalid names are rejected without creating a hub.
  for (const forged of [
    `user.${OWNER_PROFILE_ID}.ticket0`,
    `user.019b2b6c-0000-7000-8000-000000000003.ticket0`,
    "user.not-a-profile.ticket0",
    "user.ticket0.extra.part",
  ]) {
    expect((await connect(forged)).status, forged).toBe(401);
  }
  expect([...hubs.keys()].toSorted()).toEqual(["library-1", `library-1/${KIDS_PROFILE_ID}`]);

  // Each ticket opens the hub that issued it, once.
  expect((await connect(kids)).status).toBe(204);
  expect((await connect(owner)).status).toBe(204);
  expect((await connect(kids)).status).toBe(401);
  expect(hubs.get(`library-1/${KIDS_PROFILE_ID}`)?.connected).toEqual(["ticket0"]);
  expect(hubs.get("library-1")?.connected).toEqual(["ticket0"]);
});
