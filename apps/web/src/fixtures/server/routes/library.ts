import {
  createUuidV7,
  encodeBase64UrlJson,
  type PublicJobDetail,
  type PublicJobSummary,
} from "@streamist/core";
import { Hono } from "hono";

import { fixtureEntitiesFor, fixtureTrackTextForId } from "../../entities.ts";
import { FIXTURE_EPOCH, fail, ok, readJsonBody, type FixtureEnv } from "../store.ts";

function toJobSummary(detail: PublicJobDetail): PublicJobSummary {
  const { files: _files, ...summary } = detail;
  return summary;
}

export const libraryRoutes = new Hono<FixtureEnv>()
  .get("/bootstrap", (c) => {
    if (c.get("scenario").signedOut) {
      return fail(c, 401, "UNAUTHORIZED", "Not signed in");
    }
    const profile = c.get("profile");
    const state = c.get("state");
    c.header("x-streamist-session", encodeBase64UrlJson(state.session));
    c.header("x-streamist-profile-id", state.activeProfileId);
    return ok(c, {
      entities: fixtureEntitiesFor(profile),
      revision: state.revision,
    });
  })
  .get("/session", (c) => {
    if (c.get("scenario").signedOut) {
      return fail(c, 401, "UNAUTHORIZED", "Not signed in");
    }
    return ok(c, c.get("state").session);
  })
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
  .get("/system/readiness", (c) => {
    const mode = c.get("scenario").uploads;
    if (mode === "degraded") {
      return ok(c, {
        releaseId: "fixture",
        ready: false,
        capabilities: {
          mediaTransform: {
            available: false,
            state: "degraded",
            message: "Media processing containers are temporarily unavailable.",
            startedAt: FIXTURE_EPOCH,
            readyAt: null,
            updatedAt: new Date().toISOString(),
          },
        },
      });
    }
    if (mode === "deploying") {
      return ok(c, {
        releaseId: "fixture",
        ready: false,
        capabilities: {
          mediaTransform: {
            available: false,
            state: "deploying",
            message: "Media processing is starting up after an update.",
            startedAt: new Date().toISOString(),
            readyAt: null,
            updatedAt: new Date().toISOString(),
          },
        },
      });
    }
    return ok(c, {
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
    });
  })
  .get("/uploads", (c) => ok(c, { uploads: [...c.get("state").pendingUploads] }))
  .delete("/uploads/:sourceFileId", (c) => {
    const id = c.req.param("sourceFileId");
    const state = c.get("state");
    state.pendingUploads = state.pendingUploads.filter((item) => item.sourceFileId !== id);
    return ok(c, {
      aborted: true,
    });
  })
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
  .post("/library/jobs/:id/retry", async (c) => {
    const detail = c.get("state").jobs.get(c.req.param("id"));
    if (!detail) {
      return fail(c, 404, "NOT_FOUND", "Not found");
    }
    const body = await readJsonBody(c);
    const itemId = typeof body.itemId === "string" ? body.itemId : undefined;
    const now = new Date().toISOString();
    let changed = false;
    detail.files = detail.files.map((file) => {
      if (file.status !== "failed") {
        return file;
      }
      if (itemId && file.itemId !== itemId) {
        return file;
      }
      changed = true;
      const { embeddedCue: _embeddedCue, ...rest } = file;
      return {
        ...rest,
        status: "succeeded",
        attempt: file.attempt + 1,
        failure: null,
        updatedAt: now,
      };
    });
    if (changed) {
      const hasFailed = detail.files.some((file) => file.status === "failed");
      const hasSucceeded = detail.files.some((file) => file.status === "succeeded");
      detail.status = hasFailed ? (hasSucceeded ? "partially_succeeded" : "failed") : "succeeded";
      detail.updatedAt = now;
      detail.finishedAt = now;
    }
    return ok(c, {});
  })
  .post("/library/jobs/:id/cloud", (c) => {
    const detail = c.get("state").jobs.get(c.req.param("id"));
    if (!detail) {
      return fail(c, 404, "NOT_FOUND", "Not found");
    }
    detail.executor = "cloud";
    detail.status = "running";
    return ok(c, {});
  })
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
  })
  .post("/manage/library/commands", async (c) => {
    const body = await readJsonBody(c);
    const state = c.get("state");
    const commandId = typeof body.commandId === "string" ? body.commandId : createUuidV7();
    state.revision += 1;
    return ok(c, {
      commandId,
      outcome: "applied",
      revision: state.revision,
      eventIds: [createUuidV7()],
      errorCode: null,
    });
  })
  .get("/manage/library/artist-merge-preview", (c) => {
    const sourceId = c.req.query("sourceArtistId") ?? "";
    const targetId = c.req.query("targetArtistId") ?? "";
    const entities = fixtureEntitiesFor(c.get("profile"));
    const artists = entities.filter((entity) => entity.entityType === "artist");
    const source = artists.find((artist) => artist.id === sourceId);
    const target = artists.find((artist) => artist.id === targetId);
    if (!source || !target) {
      return fail(c, 404, "NOT_FOUND", "Artist not found");
    }
    const albums = entities
      .filter((entity) => entity.entityType === "album")
      .filter((album) => album.credits.some((credit) => credit.artistId === source.id))
      .map((album) => ({
        id: album.id,
        title: album.title,
        before: { credits: album.credits },
        after: {
          credits: album.credits.map((credit) =>
            credit.artistId === source.id ? { ...credit, artistId: target.id } : credit,
          ),
        },
      }));
    const tracks = entities
      .filter((entity) => entity.entityType === "track")
      .filter((track) => track.credits.some((credit) => credit.artistId === source.id))
      .map((track) => ({
        id: track.id,
        title: track.title,
        before: {
          credits: track.credits,
        },
        after: {
          credits: track.credits.map((credit) =>
            credit.artistId === source.id ? { ...credit, artistId: target.id } : credit,
          ),
        },
      }));
    return ok(c, {
      revision: c.get("state").revision,
      removedArtist: {
        id: source.id,
        name: source.name,
        description: source.description,
        sortName: source.sortName,
        aliases: source.aliases,
      },
      retainedArtist: {
        id: target.id,
        name: target.name,
        previousAliases: target.aliases,
        aliases: [...new Set([...target.aliases, source.name])],
      },
      albums,
      tracks,
      images: [],
    });
  })
  .post("/manage/library/repair", (c) =>
    ok(c, {
      revision: c.get("state").revision,
      danglingPlaylistEntries: 0,
      danglingImageOwners: 0,
      danglingTrackAlbumIds: 0,
      danglingTrackArtistIds: 0,
      orphanVariants: 0,
      terminalJobsMissingEntities: 0,
      missingVariantObjects: 0,
      missingSourceObjects: 0,
      unreferencedArtifactObjects: 2,
      requeuedJobs: 0,
      queuedArtifactDeletions: 2,
      outdatedImages: 0,
      queuedImageRefreshes: 0,
      objectScanTruncated: false,
      applied: true,
      eventIds: [],
    }),
  );
