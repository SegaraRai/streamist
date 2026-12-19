import { encodeBase64UrlJson, type PublicJobDetail, type PublicJobSummary } from "@streamist/core";
import { Hono } from "hono";

import { fixtureEntitiesFor, fixtureTrackTextForId } from "../../entities.ts";
import { FIXTURE_EPOCH, fail, ok, type FixtureEnv } from "../store.ts";

function toJobSummary(detail: PublicJobDetail): PublicJobSummary {
  const { files: _files, ...summary } = detail;
  return summary;
}

export const libraryRoutes = new Hono<FixtureEnv>()
  .get("/bootstrap", (c) => {
    const profile = c.get("profile");
    const state = c.get("state");
    c.header("x-streamist-session", encodeBase64UrlJson(state.session));
    c.header("x-streamist-profile-id", state.activeProfileId);
    return ok(c, {
      entities: fixtureEntitiesFor(profile),
      revision: state.revision,
    });
  })
  .get("/session", (c) => ok(c, c.get("state").session))
  .get("/library/sync", (c) => {
    const profile = c.get("profile");
    const state = c.get("state");
    const after = Number(c.req.query("after") ?? "0");
    return ok(c, {
      mode: "snapshot",
      entities: after >= state.revision ? [] : fixtureEntitiesFor(profile),
      deleted: [],
      revision: state.revision,
      changed: after < state.revision,
    });
  })
  .get("/system/readiness", (c) =>
    ok(c, {
      releaseId: "fixture",
      ready: true,
      capabilities: {
        mediaTransform: {
          available: true,
          state: "ready",
          message: null,
          startedAt: FIXTURE_EPOCH,
          readyAt: FIXTURE_EPOCH,
          updatedAt: FIXTURE_EPOCH,
        },
      },
    }),
  )
  .get("/library/jobs", (c) =>
    ok(c, {
      jobs: [...c.get("state").jobs.values()].map(toJobSummary),
      page: {
        hasMore: false,
        nextCursor: null,
      },
    }),
  )
  .get("/library/jobs/:id", (c) => {
    const detail = c.get("state").jobs.get(c.req.param("id"));
    return detail ? ok(c, detail) : fail(c, 404, "NOT_FOUND", "Not found");
  })
  .post("/library/jobs/:id/retry", (c) =>
    c.get("state").jobs.has(c.req.param("id")) ? ok(c, {}) : fail(c, 404, "NOT_FOUND", "Not found"),
  )
  .delete("/library/jobs/:id", (c) => {
    c.get("state").jobs.delete(c.req.param("id"));
    return ok(c, {});
  })
  .get("/library/tracks/:id/details", (c) => {
    const trackId = c.req.param("id");
    const text = fixtureTrackTextForId(trackId);
    return ok(c, {
      id: trackId,
      comment: text.comment,
      lyrics: text.lyrics,
      sourceTags: null,
      revision: c.get("state").revision,
    });
  });
