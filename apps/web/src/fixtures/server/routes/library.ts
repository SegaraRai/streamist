import {
  ArtistsNamedRequestSchema,
  ReadEntitiesRequestSchema,
  SimilarCollectionsRequestSchema,
} from "@streamist/core/api";
import type { PublicJobDetail, PublicJobSummary } from "@streamist/core/ingest";
import { EntitySchema, artistNameKey, type PublicLibraryEntity } from "@streamist/core/library";
import {
  LibraryListRequestSchema,
  LibraryPartRequestSchema,
  LibraryViewSchema,
  libraryIndexOf,
  partOfLibrary,
  selectTracks,
  stretchOfLibrary,
} from "@streamist/core/library-part";
import {
  ArtistSplitRequestSchema,
  LibraryCommandPlanError,
  planLibraryCommand,
  previewArtistSplit,
} from "@streamist/core/management";
import {
  TrackIdsRequestSchema,
  packIds,
  playbackSummary,
  playerLibraryOf,
  playerView,
  playerViewTrackIds,
  trackIdsOfLibrary,
} from "@streamist/core/playback";
import { UserIdSchema, createUuidV7 } from "@streamist/core/primitives";
import { sortByNameSimilarity } from "@streamist/core/text";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";

import { pageCookies } from "#lib/page-cookies.ts";

import { fixtureEntitiesFor, fixtureTrackTextForId } from "../../entities.ts";
import { fixtureOverview } from "../overview.ts";
import {
  FIXTURE_EPOCH,
  buildFixtureRepairReport,
  fail,
  ok,
  readJsonBody,
  type FixtureEnv,
} from "../store.ts";

function toJobSummary(detail: PublicJobDetail): PublicJobSummary {
  const { files: _files, ...summary } = detail;
  return summary;
}

interface Named {
  id: string;
  title: string;
  aliases: readonly string[];
}

function namesOf(entities: readonly PublicLibraryEntity[], kind: "album" | "artist"): Named[] {
  return entities.flatMap((entity): Named[] => {
    if (entity.entityType !== kind) {
      return [];
    }
    return entity.entityType === "artist"
      ? [{ id: entity.id, title: entity.name, aliases: entity.aliases }]
      : [{ id: entity.id, title: entity.title, aliases: [] }];
  });
}

export const libraryRoutes = new Hono<FixtureEnv>()
  .get("/bootstrap", (c) => {
    if (c.get("scenario").signedOut) {
      return fail(c, 401, "UNAUTHORIZED", "Not signed in");
    }
    const profile = c.get("profile");
    const state = c.get("state");
    const entities = fixtureEntitiesFor(profile);
    const view = LibraryViewSchema.safeParse(c.req.query("view"));
    const partial = view.success;
    const overview = fixtureOverview(
      c.get("scenario"),
      entities,
      getCookie(c, pageCookies.device) ?? null,
    );
    const index = libraryIndexOf(entities);
    const player =
      overview && view.success ? playerView(overview, playerLibraryOf(index)) : undefined;
    if (player && partial) {
      const shown = selectTracks(index, playerViewTrackIds(player));
      player.entities = entities.filter(({ id }) => shown.has(id));
    }
    if (player && view.data === "now-playing") {
      const { comment, lyrics } = fixtureTrackTextForId(player.current.trackId);
      player.text = { comment, lyrics };
    }
    return ok(c, {
      session: state.session,
      profiles: {
        profiles: state.profiles,
        activeProfileId: state.activeProfileId,
      },
      playback: overview ? playbackSummary(overview.session) : null,
      player,
      library: {
        // Return only the subset required by the requested page view, matching the API.
        ...(partial
          ? partOfLibrary(entities, view.data, {
              query: c.req.query("q"),
            })
          : {
              entities,
            }),
        revision: state.revision,
      },
    });
  })
  .get("/library/list", (c) => {
    const request = LibraryListRequestSchema.safeParse(c.req.query());
    if (!request.success) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const { entities, stretch } = stretchOfLibrary(
      fixtureEntitiesFor(c.get("profile")),
      request.data,
    );
    return ok(c, {
      revision: c.get("state").revision,
      ...stretch,
      entities,
    });
  })
  .get("/library/part", (c) => {
    const request = LibraryPartRequestSchema.safeParse(c.req.query());
    if (!request.success) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const { view, q } = request.data;
    return ok(c, {
      revision: c.get("state").revision,
      ...partOfLibrary(fixtureEntitiesFor(c.get("profile")), view, {
        query: q,
      }),
    });
  })
  .get("/library/track-ids", (c) => {
    const request = TrackIdsRequestSchema.safeParse(c.req.query());
    if (!request.success) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const { startedAt, ids } = trackIdsOfLibrary(
      fixtureEntitiesFor(c.get("profile")),
      request.data,
    );
    return ok(c, {
      revision: c.get("state").revision,
      startedAt,
      ids: packIds(ids),
    });
  })
  .post("/library/entities", async (c) => {
    const request = ReadEntitiesRequestSchema.safeParse(await readJsonBody(c));
    if (!request.success || !("ids" in request.data)) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const { ids, contents, around } = request.data;
    const entities = fixtureEntitiesFor(c.get("profile"));
    const wanted = new Set<string>(ids);
    const tracks = entities.filter(
      (entity) =>
        entity.entityType === "track" &&
        (wanted.has(entity.id) || (contents && wanted.has(entity.albumId))),
    );
    const named = selectTracks(
      libraryIndexOf(entities),
      tracks.map(({ id }) => id),
    );
    return ok(c, {
      revision: c.get("state").revision,
      entities: entities.filter(
        (entity) =>
          wanted.has(entity.id) ||
          named.has(entity.id) ||
          (contents && entity.entityType === "image" && wanted.has(entity.owner.id)) ||
          (around &&
            entity.entityType === "playlist" &&
            entity.entries.some(({ trackId }) => wanted.has(trackId))),
      ),
      next: null,
    });
  })
  .get("/library/similar", (c) => {
    const request = SimilarCollectionsRequestSchema.safeParse(c.req.query());
    if (!request.success) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const { kind, id, limit } = request.data;
    const names = namesOf(fixtureEntitiesFor(c.get("profile")), kind);
    const subject = names.find((item) => item.id === id);
    const others = names.filter((item) => item !== subject);
    return ok(c, {
      total: others.length,
      collections: subject ? sortByNameSimilarity(subject, others).slice(0, limit) : [],
    });
  })
  .post("/library/artists/named", async (c) => {
    const request = ArtistsNamedRequestSchema.safeParse(await readJsonBody(c));
    if (!request.success) {
      return fail(c, 400, "BAD_REQUEST", "Bad request");
    }
    const wanted = new Set(request.data.names.map(artistNameKey));
    return ok(c, {
      artists: namesOf(fixtureEntitiesFor(c.get("profile")), "artist").flatMap((artist) =>
        [artist.title, ...artist.aliases].some((name) => wanted.has(artistNameKey(name)))
          ? [{ ...artist, credits: 1 }]
          : [],
      ),
    });
  })
  .get("/session", (c) => {
    if (c.get("scenario").signedOut) {
      return fail(c, 401, "UNAUTHORIZED", "Not signed in");
    }
    return ok(c, c.get("state").session);
  })
  .get("/library/revision", (c) =>
    ok(c, {
      revision: c.get("state").revision,
    }),
  )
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
  .get("/library/tracks/:id/file-tags", (c) =>
    ok(c, {
      trackId: c.req.param("id"),
      tags: [],
    }),
  )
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
  .get("/library/redirects/:entityType/:entityId", (c) =>
    ok(c, {
      targetId: null,
    }),
  )
  .get("/manage/library/artist-merge-preview", (c) => {
    const sourceId = c.req.query("sourceArtistId") ?? "";
    const targetId = c.req.query("targetArtistId") ?? "";
    const preserveCreditedAs = c.req.query("preserveCreditedAs") !== "false";
    const entities = fixtureEntitiesFor(c.get("profile"));
    const artists = entities.filter((entity) => entity.entityType === "artist");
    const source = artists.find((artist) => artist.id === sourceId);
    const target = artists.find((artist) => artist.id === targetId);
    if (!source || !target) {
      return fail(c, 404, "NOT_FOUND", "Artist not found");
    }
    const preservedName = preserveCreditedAs && source.name !== target.name ? source.name : null;
    const rewriteCredit = <T extends { artistId: string; creditedAs?: string | null }>(credit: T) =>
      credit.artistId === source.id
        ? {
            ...credit,
            artistId: target.id,
            ...(credit.creditedAs == null && preservedName ? { creditedAs: preservedName } : {}),
          }
        : credit;
    const albums = entities
      .filter((entity) => entity.entityType === "album")
      .filter((album) => album.credits.some((credit) => credit.artistId === source.id))
      .map((album) => ({
        id: album.id,
        title: album.title,
        before: { credits: album.credits },
        after: {
          credits: album.credits.map(rewriteCredit),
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
          credits: track.credits.map(rewriteCredit),
        },
      }));
    // Like the API, this route returns the preview without an envelope.
    return c.json({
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
  .post("/manage/library/artist-split-preview", async (c) => {
    const command = {
      ...ArtistSplitRequestSchema.parse(await readJsonBody(c)),
      type: "artist.split" as const,
    };
    const userId = UserIdSchema.parse(createUuidV7());
    const entities = fixtureEntitiesFor(c.get("profile")).flatMap((entity) =>
      ["artist", "album", "track"].includes(entity.entityType)
        ? [EntitySchema.parse({ ...entity, userId, sourceFileId: createUuidV7() })]
        : [],
    );
    try {
      const { writes } = planLibraryCommand(entities, command, userId, new Date().toISOString());
      return ok(c, {
        revision: c.get("state").revision,
        ...previewArtistSplit(entities, command, writes),
      });
    } catch (error) {
      if (error instanceof LibraryCommandPlanError) {
        return fail(c, 422, error.code, error.code);
      }
      throw error;
    }
  })
  .get("/manage/library/repair", (c) => {
    const account = c.get("account");
    const report = buildFixtureRepairReport(c.get("scenario"), c.get("state").revision, false);
    account.usage = {
      ...account.usage,
      lastRepair: {
        checkedAt: new Date().toISOString(),
        applied: false,
        trigger: "manual",
        report,
      },
    };
    return ok(c, report);
  })
  .post("/manage/library/repair", (c) => {
    const account = c.get("account");
    const report = buildFixtureRepairReport(c.get("scenario"), c.get("state").revision, true);
    const mediaWork = report.outdatedImages + report.outdatedMetadata;
    account.usage = {
      ...account.usage,
      lastRepair: {
        checkedAt: new Date().toISOString(),
        applied: true,
        trigger: "manual",
        report,
      },
      activeRepairJob:
        mediaWork > 0
          ? {
              jobId: "0198ad68-0e00-7000-8000-00000000r001",
              totalItems: mediaWork,
              completedItems: 0,
              failedItems: 0,
              runningItems: Math.min(2, mediaWork),
              pendingItems: Math.max(0, mediaWork - 2),
            }
          : null,
    };
    return ok(c, report);
  })
  .post("/manage/library/reconcile/deletions", (c) =>
    ok(c, {
      attempted: 2,
      deleted: 2,
      failed: 0,
      protected: 0,
      remaining: 0,
    }),
  );
