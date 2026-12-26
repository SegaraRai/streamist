import { PLAY_PAGE, PlayPurgeRequestSchema } from "@streamist/core/playback";
import { Hono } from "hono";

import { fail, ok, readJsonBody, type FixtureEnv } from "../store.ts";

export const playRoutes = new Hono<FixtureEnv>()
  .get("/", (c) => {
    const { plays } = c.get("state");
    const from = Number(c.req.query("cursor") ?? 0);
    const end = from + PLAY_PAGE;
    return ok(c, {
      plays: plays.slice(from, end),
      nextCursor: end < plays.length ? String(end) : null,
    });
  })
  .post("/", (c) => ok(c, null))
  .post("/purge", async (c) => {
    const request = PlayPurgeRequestSchema.safeParse(await readJsonBody(c));
    if (!request.success) {
      return fail(c, 400, "INVALID", "Invalid request");
    }
    const state = c.get("state");
    const { data } = request;
    const kept = state.plays.filter((play) =>
      "playId" in data ? play.playId !== data.playId : play.startedAt < (data.since ?? 0),
    );
    const purged = state.plays.length - kept.length;
    state.plays = kept;
    return ok(c, { purged });
  });
