import { INVITATION_EXPIRY_DAYS } from "@streamist/core/management";
import { createUuidV7 } from "@streamist/core/primitives";
import { Hono } from "hono";

import { ok, readJsonBody, type FixtureEnv, type FixtureInvitation } from "../store.ts";

export const instanceRoutes = new Hono<FixtureEnv>()
  .get("/backups", (c) => ok(c, c.get("state").backups))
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
