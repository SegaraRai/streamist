import { randomUUIDv7 } from "node:crypto";

import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { USER_AGENT_MAX_LENGTH } from "@streamist/core/text";
import { describe, expect, it, vi } from "vite-plus/test";

import { app } from "../src/index.ts";
import { SYNC_DELTA_LIMIT } from "../src/sync/sync-history.ts";
import { sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";
import { browserRequest } from "./http-fixtures.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));
vi.mock("../src/ops/readiness.ts", async (original) => ({
  ...(await original<typeof import("../src/ops/readiness.ts")>()),
  requireMediaTransform: async () => null,
}));

const userId = randomUUIDv7();

/** A library with `artists` artists, one revision each. */
async function account(artists: number) {
  const { library } = await openLibrary();
  const ids = Array.from({ length: artists }, () => randomUUIDv7());
  for (const [index, artistId] of ids.entries()) {
    const receipt = LibraryCommandReceiptSchema.parse(
      data(
        library.execute(
          {
            userId,
            ownerName: "Owner",
            profileId: null,
            mediaOrigin: null,
          },
          {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: index,
            createdAt: new Date().toISOString(),
            command: {
              type: "artist.create",
              artistId,
              name: `Artist ${String(index)}`,
            },
          },
        ),
      ),
    );
    expect(receipt.outcome).toBe("applied");
  }
  return { userId, library, ids };
}

const REPORT = {
  issues: [],
};

describe("endpoints with optional JSON bodies", () => {
  const itemId = randomUUIDv7();
  const retry = `/library/jobs/${randomUUIDv7()}/retry`;
  const repair = "/manage/library/repair";

  /** Sends a request and answers its status and what the library was asked to do. */
  async function send(path: string, request: Parameters<typeof browserRequest>[3]) {
    const calls: unknown[] = [];
    const library = {
      // What it refuses shows that the request got through the validation.
      retryJob: async (_jobId: string, options: unknown) => {
        calls.push(options);
        return {
          ok: false,
          status: 409,
          message: "Reached",
        };
      },
      repair: async (_apply: boolean, _userId: string, executor: unknown) => {
        calls.push(executor);
        return {
          ok: true,
          data: REPORT,
        };
      },
    };
    const { status } = await browserRequest(
      {
        userId,
        library,
      },
      "POST",
      path,
      request,
    );
    return {
      status,
      calls,
    };
  }

  it.each([
    ["with no Content-Type", { contentType: null }],
    ["with application/json", {}],
    ["containing only whitespace", { body: " \n" }],
    ["as an empty string", { body: "" }],
  ])("treats an empty body %s as default options", async (_name, request) => {
    const retried = await send(retry, request);
    expect(retried.status).toBe(409);
    expect(retried.calls.map((options) => options ?? {})).toEqual([{}]);
    expect((await send(repair, request)).calls).toEqual(["cloud"]);
  });

  it.each([
    ["JSON", "application/json"],
    ["JSON with a charset", "application/json; charset=utf-8"],
    ["nothing", null],
    ["text", "text/plain"],
    ["a form, as curl does", "application/x-www-form-urlencoded"],
  ])("parses JSON options when Content-Type is %s", async (_name, contentType) => {
    expect(await send(retry, { body: JSON.stringify({ itemId }), contentType })).toEqual({
      status: 409,
      calls: [{ itemId }],
    });
    expect((await send(repair, { body: '{"transcode":"local"}', contentType })).calls).toEqual([
      "local",
    ]);
    expect((await send(repair, { body: "{}", contentType })).calls).toEqual(["cloud"]);
  });

  it.each(["not JSON", "null", "[]", '{"itemId":"x","transcode":"x"}'])(
    "refuses %s",
    async (body) => {
      expect(await send(retry, { body })).toEqual({ status: 400, calls: [] });
      expect(await send(repair, { body })).toEqual({ status: 400, calls: [] });
    },
  );
});

describe("GET /library/sync", () => {
  const sync = async (opened: Awaited<ReturnType<typeof account>>, query: string) => {
    const { status, body } = await browserRequest(opened, "GET", `/library/sync${query}`);
    const answer = body.data as { mode: string; entities: unknown[] } | undefined;
    return answer ? [status, answer.mode, answer.entities.length] : [status];
  };

  it("validates the `after` revision query parameter", async () => {
    const opened = await account(3);
    expect(await sync(opened, "?after=1")).toEqual([200, "delta", 2]);
    expect(await sync(opened, "?after=3")).toEqual([200, "delta", 0]);
    expect(await sync(opened, "")).toEqual([200, "delta", 3]);
    expect(await sync(opened, "?after=")).toEqual([200, "delta", 3]);
    for (const after of ["-1", "1.5", "abc", "1e400", "9007199254740993"]) {
      expect(await sync(opened, `?after=${after}`), after).toEqual([400]);
    }
  });

  it("falls back to the default limit for missing or invalid `limit` values", async () => {
    // One more change than the default takes, so that the default answers the whole library.
    const opened = await account(251);
    expect(await sync(opened, "?after=0&limit=251")).toEqual([200, "delta", 251]);
    expect(await sync(opened, `?after=0&limit=${String(SYNC_DELTA_LIMIT * 5)}`)).toEqual([
      200,
      "delta",
      251,
    ]);
    for (const query of ["", "&limit=", "&limit=0", "&limit=-1", "&limit=1.5", "&limit=x"]) {
      expect(await sync(opened, `?after=0${query}`), query).toEqual([200, "snapshot", 251]);
      expect(await sync(opened, `?after=1${query}`), query).toEqual([200, "delta", 250]);
    }
  });
});

it("GET /library/jobs rejects invalid limit or cursor parameters", async () => {
  const opened = await account(0);
  const status = async (query: string) =>
    (await browserRequest(opened, "GET", `/library/jobs${query}`)).status;
  const cursor = btoa(JSON.stringify([1, "job"]));
  for (const query of ["", "?limit=1", "?limit=100", "?cursor=", `?cursor=${cursor}`]) {
    expect(await status(query), query).toBe(200);
  }
  for (const query of [
    "?limit=",
    "?limit=0",
    "?limit=101",
    "?limit=1.5",
    "?limit=x",
    "?cursor=x",
  ]) {
    expect(await status(query), query).toBe(400);
  }
});

it("GET /manage/library/artist-merge-preview validates artist IDs and preserveCreditedAs", async () => {
  const opened = await account(2);
  const [source, target] = opened.ids as [string, string];
  const preview = (query: Record<string, string>) =>
    browserRequest(
      opened,
      "GET",
      `/manage/library/artist-merge-preview?${String(new URLSearchParams(query))}`,
    );
  const artists = { sourceArtistId: source, targetArtistId: target };
  for (const query of [
    artists,
    { ...artists, preserveCreditedAs: "true" },
    { ...artists, preserveCreditedAs: "false" },
    { ...artists, preserveCreditedAs: "maybe" },
  ]) {
    const { status, body } = await preview(query);
    expect(status).toBe(200);
    // The preview is the whole answer, without an envelope.
    expect(body).toMatchObject({ revision: 2, removedArtist: { id: source } });
  }
  for (const query of [
    {},
    { sourceArtistId: source },
    { sourceArtistId: source, targetArtistId: "x" },
    { sourceArtistId: source, targetArtistId: source },
  ] as Record<string, string>[]) {
    expect((await preview(query)).status, JSON.stringify(query)).toBe(400);
  }
  expect(
    (
      await preview({
        ...artists,
        targetArtistId: randomUUIDv7(),
      })
    ).status,
  ).toBe(422);
});

describe("oversized request bodies", () => {
  const accounts = fakeD1(openAccountsDb());
  const anybody = async (path: string, contentType: string, body: string) =>
    app.request(
      path,
      {
        method: "POST",
        headers: { "content-type": contentType, origin: "https://streamist.example" },
        body,
      },
      { APP_ORIGIN: "https://streamist.example", ACCOUNTS: accounts },
    );

  it("rejects oversized unauthenticated bodies before authentication", async () => {
    const code = (length: number) => JSON.stringify({ code: "a".repeat(length) });
    const invitation = "/api/auth/register/invitation";
    expect((await anybody(invitation, "application/json", code(60_000))).status).toBe(404);
    const refused = await anybody(invitation, "application/json", code(70_000));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ error: { code: "limit_exceeded" } });
    const form = `client_id=streamist-cli&token=${"a".repeat(70_000)}`;
    for (const path of ["/oauth/token", "/oauth/revoke"]) {
      const { status } = await anybody(path, "application/x-www-form-urlencoded", form);
      expect(status, path).toBe(413);
    }
  });

  it("rejects oversized authenticated bodies after authentication", async () => {
    const body = JSON.stringify({ transcode: "local", padding: "a".repeat(17 * 1024 * 1024) });
    const path = "/manage/library/repair";
    const signedIn = await browserRequest({ userId, library: {} }, "POST", path, { body });
    expect(signedIn.status).toBe(413);
    expect((await anybody(`/api${path}`, "application/json", body)).status).toBe(401);
  });
});

it("truncates oversized legacy user-agent strings when listing browser sessions", async () => {
  const db = openAccountsDb();
  try {
    const later = Date.now() + 60_000;
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('o','owner','Owner','o',1,1,1);
 `);
    db.prepare(
      `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
       VALUES ('s', ?, 'o', ?, 1, 1, ?)`,
    ).run(await sha256("token"), later, "a".repeat(5_000));
    const response = await app.request(
      "/api/manage/account/sessions",
      { headers: { cookie: "streamist_session=token" } },
      { APP_ORIGIN: "https://streamist.example", ACCOUNTS: fakeD1(db) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { sessions: [{ id: "s", userAgent: "a".repeat(USER_AGENT_MAX_LENGTH) }] },
    });
  } finally {
    db.close();
  }
});
