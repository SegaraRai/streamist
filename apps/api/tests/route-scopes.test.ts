import { SCOPES } from "@streamist/core/scopes";
import { describe, expect, it, vi } from "vite-plus/test";

import { announcesAccount } from "../src/auth/announce.ts";
import { authenticate, isScopeCheck } from "../src/auth/principal.ts";
import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";

// Only the routes are under test; the runtime classes they import are never constructed.
vi.mock("cloudflare:workers", () => ({ DurableObject: Object, WorkflowEntrypoint: Object }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

type Route = (typeof app.routes)[number];

function covers(middleware: Route, route: Route): boolean {
  if (middleware.method !== "ALL" && middleware.method !== route.method) {
    return false;
  }
  if (middleware.path.endsWith("/*")) {
    const prefix = middleware.path.slice(0, -2);
    return route.path === prefix || route.path.startsWith(prefix + "/");
  }
  return middleware.path === route.path;
}

const PROFILE_ID = "019b2b6c-0000-7000-8000-000000000000";
const JOB_ID = "019b2b6c-0000-7000-8000-000000000001";

describe("route scopes", () => {
  it("declares a scope on every authenticated route", () => {
    const authentications = app.routes.filter(({ handler }) => handler === authenticate);
    const checks = app.routes.filter(({ handler }) => isScopeCheck(handler));
    // Middleware answers no request, so it needs no scope.
    const middleware = new Set<Route["handler"]>([authenticate, announcesAccount]);
    const undeclared = app.routes
      .filter(({ handler }) => !middleware.has(handler) && !isScopeCheck(handler))
      .filter((route) => authentications.some((authentication) => covers(authentication, route)))
      .filter((route) => !checks.some((check) => covers(check, route)))
      .map(({ method, path }) => `${method} ${path}`);
    expect(undeclared).toEqual([]);
    expect(authentications.length).toBeGreaterThan(5);
  });

  const token = "a".repeat(43);
  const request = (
    scope: string,
    method: string,
    path: string,
    owner = true,
    headers: Record<string, string> = {},
  ) => {
    const library = vi.fn(async () =>
      Response.json({
        ok: true,
        data: {
          revision: 3,
        },
      }),
    );
    const env = {
      APP_ORIGIN: "https://streamist.example",
      ACCOUNTS: {
        batch: async () => [],
        prepare: (sql: string) => {
          const tokenRow = {
            id: "user",
            username: "owner",
            display_name: "Owner",
            locale: "en",
            created_at: 0,
            updated_at: 0,
            durable_object_name: "user",
            is_owner: owner ? 1 : 0,
            scope,
            client_id: "streamist-cli",
            family_id: "family",
          };
          const bound = {
            first: async () => tokenRow,
            all: async () => ({
              results: sql.includes("oauth_access_tokens") ? [tokenRow] : [],
            }),
            run: async () => ({}),
          };
          return {
            ...bound,
            bind: () => bound,
          };
        },
      },
      // Every RPC method of the library stub answers through the same spy.
      LIBRARIES: {
        getByName: () =>
          new Proxy(
            {},
            {
              get: () => library,
            },
          ),
      },
    } as unknown as Env;
    return {
      library,
      response: app.request(
        "https://streamist.example" + path,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            ...headers,
          },
          ...(method === "GET" ? {} : { body: "{}" }),
        },
        env,
      ),
    };
  };

  it("removes a completed job with no discarded source files without issuing an empty D1 batch", async () => {
    const removal = request(
      "library:write offline_access",
      "DELETE",
      `/api/library/jobs/${JOB_ID}`,
    );
    // The library answers over RPC with a plain result.
    removal.library.mockImplementation(
      async () =>
        ({
          ok: true,
          data: {
            removed: true,
            deletedSourceFileIds: [],
          },
        }) as unknown as Response,
    );
    const response = await removal.response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        removed: true,
      },
    });
  });

  it("restricts bearer tokens to routes permitted by their granted scopes", async () => {
    const read = "library:read signins:read offline_access";
    const reading = request(read, "GET", "/api/library/revision");
    expect((await reading.response).status).toBe(200);
    expect(reading.library).toHaveBeenCalledOnce();

    for (const [method, path, scope] of [
      ["POST", "/api/manage/library/commands", "library:write"],
      ["POST", "/api/uploads", "uploads"],
      ["PATCH", "/api/manage/account", "account:write"],
      ["DELETE", "/api/manage/account/sessions/s", "signins:write"],
      ["DELETE", "/api/manage/account/grants/g", "signins:write"],
      ["GET", "/api/playback", "playback"],
      ["GET", "/api/playback/queue", "playback"],
      ["POST", "/api/playback/control", "playback"],
      ["POST", "/api/playback/tickets", "playback"],
      ["POST", "/api/plays", "playback"],
      ["GET", "/api/plays", "history:read"],
      ["GET", "/api/manage/instance/backups", "members:read"],
      ["POST", "/api/manage/instance/backups", "members:write"],
      ["GET", "/api/manage/instance/members", "members:read"],
      ["GET", "/api/manage/instance/invitations", "members:read"],
      ["POST", "/api/manage/instance/invitations", "members:write"],
      ["DELETE", "/api/manage/instance/invitations/i", "members:write"],
    ] as const) {
      const denied = request(read, method, path);
      const response = await denied.response;
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.headers.get("www-authenticate")).toContain(`scope="${scope}"`);
      expect(denied.library).not.toHaveBeenCalled();
    }

    // No token may write the policy that agents follow, whatever its stored scopes say.
    const policy = request(
      "library:write policy:write offline_access",
      "PUT",
      "/api/manage/library/policy",
    );
    expect((await policy.response).status).toBe(403);
    expect(policy.library).not.toHaveBeenCalled();

    // Only the instance owner holds the members scopes, whatever another account's token says;
    // asking again for them would not help, so the refusal names no scope.
    const owner = request("members:read offline_access", "GET", "/api/manage/instance/members");
    expect((await owner.response).status).not.toBe(403);
    const member = await request(
      "members:read offline_access",
      "GET",
      "/api/manage/instance/members",
      false,
    ).response;
    expect(member.status).toBe(403);
    expect(member.headers.get("www-authenticate")).toBeNull();

    // Any token reads who it signs in as.
    const session = request("library:read offline_access", "GET", "/api/session");
    expect((await session.response).status).not.toBe(403);

    // Passkeys sign in to the account: no token changes them, whatever it holds.
    const every = [...SCOPES, "offline_access"].join(" ");
    for (const [method, path] of [
      ["PATCH", "/api/manage/account/passkeys/key"],
      ["DELETE", "/api/manage/account/passkeys/key"],
      ["POST", "/api/auth/passkeys/options"],
      ["POST", "/api/auth/passkeys/verify"],
      // A token that could change what an app may do would grant itself the rest.
      ["PUT", "/api/manage/account/grants/g/scopes"],
      // What is erased from the history is gone, so no token erases it either.
      ["POST", "/api/plays/purge"],
    ] as const) {
      const response = await request(every, method, path).response;
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.headers.get("www-authenticate")).toBeNull();
    }
    const listing = request("signins:read offline_access", "GET", "/api/manage/account/passkeys");
    expect((await listing.response).status).toBe(200);

    // An agent without account access still checks its edits against the library revision.
    const revision = request("library:read offline_access", "GET", "/api/library/revision");
    expect((await revision.response).status).toBe(200);
    const unread = request("signins:read offline_access", "GET", "/api/library/revision");
    expect((await unread.response).status).toBe(403);
  });

  it("rejects mutations and previews on managed profiles while permitting reads", async () => {
    const every = [...SCOPES, "offline_access"].join(" ");
    const managed = { "x-streamist-profile": PROFILE_ID };
    for (const [method, path] of [
      ["POST", "/api/manage/library/commands"],
      ["POST", "/api/manage/library/artist-merge-preview"],
      ["POST", "/api/manage/library/album-merge-preview"],
      ["POST", "/api/manage/library/artist-split-preview"],
      ["POST", "/api/manage/library/track-batch-preview"],
      ["POST", "/api/manage/profiles"],
      ["PUT", "/api/manage/profiles/p/rules"],
      ["PATCH", "/api/manage/profiles/p"],
      ["DELETE", "/api/manage/profiles/p"],
      ["POST", "/api/manage/library/trash/t/restore"],
      ["POST", "/api/manage/library/repair"],
      ["POST", "/api/manage/library/reconcile/deletions"],
      ["POST", "/api/library/jobs/j/retry"],
      ["POST", "/api/library/jobs/j/cloud"],
      ["DELETE", "/api/library/jobs/j"],
      ["POST", "/api/uploads"],
      ["GET", "/api/uploads"],
    ] as const) {
      const denied = request(every, method, path, true, managed);
      // The library says the profile is a managed one.
      denied.library.mockImplementation(async () => false as unknown as Response);
      const response = await denied.response;
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(denied.library, `${method} ${path}`).toHaveBeenCalledOnce();
    }
    const reading = request(every, "GET", "/api/library/revision", true, managed);
    expect((await reading.response).status).toBe(200);
    // Without a profile the owner views the library, and no one is asked.
    const owner = request(every, "POST", "/api/manage/library/repair");
    expect((await owner.response).status).not.toBe(403);
    // A page of the owner's view keeps it, whatever profile another tab put in the cookie.
    const pinned = request(every, "POST", "/api/uploads/s/f/complete", true, {
      "x-streamist-profile": "owner",
      cookie: `streamist_profile=${PROFILE_ID}`,
    });
    pinned.library.mockImplementation(async () => false as unknown as Response);
    expect((await pinned.response).status).not.toBe(403);
  });

  it("rejects unknown or malformed bearer tokens without falling back to session cookies", async () => {
    const response = await app.request(
      "https://streamist.example/api/library/revision",
      { headers: { authorization: "Bearer short", cookie: "streamist_session=x" } },
      {},
    );
    expect(response.status).toBe(401);
  });
});
