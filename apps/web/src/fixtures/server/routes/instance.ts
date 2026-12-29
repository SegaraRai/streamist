import { INVITATION_EXPIRY_DAYS } from "@streamist/core/account";
import { createUuidV7 } from "@streamist/core/primitives";
import { Hono } from "hono";

import { fail, ok, readJsonBody, type FixtureEnv, type FixtureInvitation } from "../store.ts";

/** How long a backup started in the preview runs. */
const FIXTURE_BACKUP_MILLIS = 5_000;

export const instanceRoutes = new Hono<FixtureEnv>()
  .get("/backups", (c) => ok(c, c.get("state").backups))
  .post("/backups", (c) => {
    const state = c.get("state");
    const { backups } = state;
    if (backups.blockedBy) {
      return fail(c, 409, "backup_running", "A backup is already running");
    }
    const startedAt = new Date().toISOString();
    const run = {
      startedAt,
      libraries: state.members.length,
      failures: [],
      error: null,
    };
    state.backups = {
      ...backups,
      latest: {
        ...run,
        finishedAt: null,
        outcome: "running",
      },
      blockedBy: "running",
    };
    setTimeout(() => {
      const finishedAt = new Date().toISOString();
      state.backups = {
        ...backups,
        latest: {
          ...run,
          finishedAt,
          outcome: "succeeded",
        },
        lastSucceededAt: finishedAt,
      };
    }, FIXTURE_BACKUP_MILLIS);
    return ok(c, state.backups, 202);
  })
  .get("/members", (c) =>
    ok(c, {
      members: [...c.get("state").members],
    }),
  )
  .get("/invitations", (c) =>
    ok(c, {
      invitations: [...c.get("state").invitations],
    }),
  )
  .post("/invitations", async (c) => {
    const body = await readJsonBody(c);
    const username =
      typeof body.username === "string" && body.username.trim() ? body.username.trim() : null;
    const now = new Date();
    const invitation: FixtureInvitation = {
      id: createUuidV7(),
      username,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + INVITATION_EXPIRY_DAYS * 24 * 60 * 60_000).toISOString(),
    };
    const state = c.get("state");
    state.invitations = [invitation, ...state.invitations];
    const code = username ? "fixture-fixed" : "fixture-open";
    return ok(
      c,
      {
        invitation,
        url: new URL(`/register#code=${code}`, c.req.url).href,
        replaced: false,
      },
      201,
    );
  })
  .delete("/invitations/:id", (c) => {
    const id = c.req.param("id");
    const state = c.get("state");
    state.invitations = state.invitations.filter((item) => item.id !== id);
    return ok(c, {});
  });
