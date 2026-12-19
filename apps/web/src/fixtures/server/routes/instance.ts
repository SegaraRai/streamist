import { Hono } from "hono";

import { ok, type FixtureEnv } from "../store.ts";

export const instanceRoutes = new Hono<FixtureEnv>()
  .get("/backups", (c) => ok(c, c.get("state").backups))
  .get("/members", (c) =>
    ok(c, {
      members: [],
    }),
  )
  .get("/invitations", (c) =>
    ok(c, {
      invitations: [],
    }),
  );
