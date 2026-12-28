import {
  ArtistsNamedRequestSchema,
  EntityRedirectTypeSchema,
  LibrarySearchRequestSchema,
  MatchTracksRequestSchema,
  LibraryChangesRequestSchema,
  ReadEntitiesRequestSchema,
  SimilarCollectionsRequestSchema,
} from "@streamist/core/api";
import { RetryJobRequestSchema, TransformQueueMessageSchema } from "@streamist/core/ingest";
import { SEARCH_QUERY_MAX_LENGTH } from "@streamist/core/library";
import {
  LibraryListRequestSchema,
  LibraryPartRequestSchema,
  LibraryViewSchema,
} from "@streamist/core/library-part";
import { LibraryQueryRequestSchema } from "@streamist/core/library-sql";
import {
  AUTO_LOCALE,
  acceptedLanguages,
  localeSetting,
  resolveLocale,
} from "@streamist/core/locale";
import { TrackIdsRequestSchema } from "@streamist/core/playback";
import {
  AlbumIdSchema,
  ArtistIdSchema,
  JobIdSchema,
  TrackIdSchema,
} from "@streamist/core/primitives";
import { Hono, type Context } from "hono";
import { batch } from "reylo";
import { z } from "zod";

import packageJson from "../../package.json" with { type: "json" };
import deleteUpload from "../accounts-db/uploads/delete-upload.sql";
import {
  authenticate,
  defineAppHandler,
  optionalJsonBody,
  orNotFound,
  requireIdentity,
  requireScope,
  type AppEnv,
} from "../auth/principal.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import type { PlaybackOverview } from "../playback/durable-object.ts";
import { jsonError, sha256 } from "../utils.ts";
import { callerLibrary, libraryCaller, requireOwnerView } from "./caller.ts";
import { JobPageRequestSchema } from "./jobs.ts";
import { querySandboxName } from "./query-sandbox.ts";
import { failureResponse, queryUnavailable, resultResponse } from "./result.ts";
import { SyncRequestSchema } from "./sync.ts";

function sessionData(context: Context<AppEnv>, revision: number) {
  const { user } = context.var.principal;
  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      // The language this device shows; `auto` follows the language its requests ask for.
      locale: resolveLocale(user.locale, acceptedLanguages(context.req.header("accept-language"))),
      localeSetting: localeSetting(user.locale) ?? AUTO_LOCALE,
      revision,
      createdAt: new Date(user.createdAt).toISOString(),
      updatedAt: new Date(user.updatedAt).toISOString(),
    },
    revision,
    instanceOwner: user.owner,
    serverVersion: packageJson.version,
  };
}

/** Session and bootstrap routes returning account identity and initial library snapshots. */
export const session = new Hono<AppEnv>();

session.get("/session", authenticate, requireIdentity, async (context) => {
  const revision = await callerLibrary(context).revision();
  return context.json({
    ok: true,
    data: sessionData(context, revision),
  });
});

export type BootstrapSession = ReturnType<typeof sessionData>;

export type BootstrapMetadata = {
  session: BootstrapSession;
  /** Playback hub state for the profile, or null when not requested or unreachable. */
  overview: PlaybackOverview | null;
};

const BootstrapQuerySchema = z.object({
  view: LibraryViewSchema.optional(),
  /** Search query string used when `view` is `"search"`. */
  q: z.string().max(SEARCH_QUERY_MAX_LENGTH).optional(),
});

session.get(
  "/bootstrap",
  authenticate,
  requireScope("library:read"),
  defineAppHandler({ query: BootstrapQuerySchema })(async (context, { query }) => {
    const startedAt = performance.now();
    const caller = libraryCaller(context);
    // Include playback hub state only for SSR view renders when the caller holds `playback` scope.
    const snapshotResponse = await callerLibrary(context).bootstrap(
      caller,
      query.view,
      sessionData(context, 0),
      query.view !== undefined && context.var.principal.scopes.has("playback"),
      query.q,
    );
    if (!snapshotResponse.ok) {
      return snapshotResponse;
    }
    const finishedAt = performance.now();
    const headers = new Headers(snapshotResponse.headers);
    const snapshotTiming = headers.get("server-timing");
    const libraryTiming = `library;dur=${(finishedAt - startedAt).toFixed(1)}`;
    headers.set(
      "server-timing",
      snapshotTiming ? `${libraryTiming}, ${snapshotTiming}` : libraryTiming,
    );
    return new Response(snapshotResponse.body, {
      status: snapshotResponse.status,
      headers,
    });
  }),
);

/** Reading the library and its jobs. */
export const library = new Hono<AppEnv>();

library.use("*", authenticate);

library.get("/snapshot", requireScope("library:read"), (context) =>
  callerLibrary(context).snapshot(libraryCaller(context)),
);

library.get(
  "/sync",
  requireScope("library:read"),
  defineAppHandler({ query: SyncRequestSchema })(async (context, { query }) =>
    resultResponse(await callerLibrary(context).sync(libraryCaller(context), query)),
  ),
);

// Lightweight revision check for optimistic concurrency without fetching the library snapshot.
library.get("/revision", requireScope("library:read"), async (context) =>
  context.json({
    ok: true,
    data: {
      revision: await callerLibrary(context).revision(),
    },
  }),
);

/**
 * Executes a read-only SQL query against the caller's profile view in an isolated query sandbox DO.
 */
library.post(
  "/query",
  requireScope("library:read"),
  defineAppHandler({
    json: (value) => {
      const parsed = LibraryQueryRequestSchema.safeParse(value);
      return parsed.success
        ? parsed.data
        : jsonError('Send the query as {"sql": "SELECT …"}', 400, "invalid_query");
    },
  })(async (context, { json }) => {
    const caller = libraryCaller(context);
    const libraryName = context.var.principal.user.durableObjectName;
    const sandbox = context.env.LIBRARY_QUERIES.getByName(
      querySandboxName(
        libraryName,
        caller.profileId,
        context.var.principal.scopes.has("history:read"),
      ),
    );
    const logFailure = (event: string, error: unknown) =>
      console.error(
        structuredLog("error", event, {
          correlationId: context.get("operation")?.correlationId,
          userId: context.var.principal.user.id,
          ...diagnosticError(error),
        }),
      );
    let revision: number;
    try {
      revision = await sandbox.catchUp({
        library: libraryName,
        caller,
      });
    } catch (error) {
      logFailure("library.query_catch_up_failed", error);
      return failureResponse(queryUnavailable());
    }
    try {
      return resultResponse(
        await sandbox.query({
          sql: json.sql,
          revision,
        }),
      );
    } catch (error) {
      // Query syntax/runtime errors are returned as values; thrown errors indicate platform
      // termination (typically CPU/memory limit reset), whose messages vary.
      logFailure("library.query_failed", error);
      return jsonError(
        "The query took too long or used too much memory. Narrow it with WHERE or LIMIT, give a recursive WITH an end, or avoid joining large tables without a condition.",
        422,
        "query_timeout",
      );
    }
  }),
);

library.get(
  "/jobs",
  requireScope("library:read"),
  defineAppHandler({ query: JobPageRequestSchema })(async (context, { query }) =>
    resultResponse(await callerLibrary(context).jobs(query)),
  ),
);

const trackParam = orNotFound(
  z.object({
    trackId: TrackIdSchema,
  }),
);

const jobParam = orNotFound(
  z.object({
    jobId: JobIdSchema,
  }),
);

const redirectParam = orNotFound(
  z.object({
    entityType: EntityRedirectTypeSchema,
    entityId: z.union([AlbumIdSchema, ArtistIdSchema]),
  }),
);

library.get(
  "/changes",
  requireScope("library:read"),
  defineAppHandler({ query: LibraryChangesRequestSchema })(async (context, { query }) => {
    const name = await sha256(context.var.principal.user.durableObjectName);
    return callerLibrary(context).changes(libraryCaller(context), name, query);
  }),
);

library.post(
  "/entities",
  requireScope("library:read"),
  defineAppHandler({ json: ReadEntitiesRequestSchema })(async (context, { json }) =>
    callerLibrary(context).entities(libraryCaller(context), json),
  ),
);

library.get(
  "/list",
  requireScope("library:read"),
  defineAppHandler({ query: LibraryListRequestSchema })(async (context, { query }) =>
    callerLibrary(context).list(libraryCaller(context), query),
  ),
);

library.get(
  "/part",
  requireScope("library:read"),
  defineAppHandler({ query: LibraryPartRequestSchema })(async (context, { query }) =>
    callerLibrary(context).part(libraryCaller(context), query),
  ),
);

library.get(
  "/track-ids",
  requireScope("library:read"),
  defineAppHandler({ query: TrackIdsRequestSchema })(async (context, { query }) =>
    callerLibrary(context).trackIds(libraryCaller(context), query),
  ),
);

library.post(
  "/artists/named",
  requireScope("library:read"),
  defineAppHandler({ json: ArtistsNamedRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).artistsNamed(libraryCaller(context), json)),
  ),
);

library.get(
  "/similar",
  requireScope("library:read"),
  defineAppHandler({ query: SimilarCollectionsRequestSchema })(async (context, { query }) =>
    resultResponse(await callerLibrary(context).similarCollections(libraryCaller(context), query)),
  ),
);

library.get(
  "/search",
  requireScope("library:read"),
  defineAppHandler({ query: LibrarySearchRequestSchema })(async (context, { query }) =>
    resultResponse(await callerLibrary(context).search(libraryCaller(context), query)),
  ),
);

library.get(
  "/tracks/matching",
  requireScope("library:read"),
  defineAppHandler({ query: MatchTracksRequestSchema })(async (context, { query }) =>
    resultResponse(
      await callerLibrary(context).tracksMatching(libraryCaller(context), query.query),
    ),
  ),
);

library.get("/tags", requireScope("library:read"), async (context) =>
  resultResponse(await callerLibrary(context).tags(libraryCaller(context))),
);

library.get(
  "/tracks/:trackId/analysis",
  requireScope("library:read"),
  defineAppHandler({ param: trackParam })(async (context, { param }) =>
    resultResponse(
      await callerLibrary(context).trackAnalysis(libraryCaller(context), param.trackId),
    ),
  ),
);

library.get(
  "/tracks/:trackId/details",
  requireScope("library:read"),
  defineAppHandler({ param: trackParam })(async (context, { param }) =>
    resultResponse(
      await callerLibrary(context).trackDetails(libraryCaller(context), param.trackId),
    ),
  ),
);

library.get(
  "/tracks/:trackId/file-tags",
  requireScope("library:read"),
  defineAppHandler({ param: trackParam })(async (context, { param }) =>
    resultResponse(
      await callerLibrary(context).trackFileTags(libraryCaller(context), param.trackId),
    ),
  ),
);

library.get(
  "/redirects/:entityType/:entityId",
  requireScope("library:read"),
  defineAppHandler({ param: redirectParam })(async (context, { param }) =>
    resultResponse(
      await callerLibrary(context).entityRedirect(
        libraryCaller(context),
        param.entityType,
        param.entityId,
      ),
    ),
  ),
);

library.get(
  "/jobs/:jobId",
  requireScope("library:read"),
  defineAppHandler({ param: jobParam })(async (context, { param }) =>
    resultResponse(await callerLibrary(context).job(libraryCaller(context), param.jobId)),
  ),
);

library.post(
  "/jobs/:jobId/retry",
  requireScope("library:write"),
  requireOwnerView,
  optionalJsonBody,
  defineAppHandler({
    param: jobParam,
    json: RetryJobRequestSchema,
  })(async (context, { param, json }) => {
    const unavailable = await requireMediaTransform(context.env);
    if (unavailable) {
      return unavailable;
    }
    const result = await callerLibrary(context).retryJob(param.jobId, json);
    if (!result.ok) {
      return failureResponse(result);
    }
    return queueCommands(context, result.data.commands, "Retry produced no transform commands");
  }),
);

// Reassigns remaining items of a local-transcode job to cloud Containers.
library.post(
  "/jobs/:jobId/cloud",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ param: jobParam })(async (context, { param }) => {
    const unavailable = await requireMediaTransform(context.env);
    if (unavailable) {
      return unavailable;
    }
    const result = await callerLibrary(context).moveJobToCloud(param.jobId);
    if (!result.ok) {
      return failureResponse(result);
    }
    return queueCommands(context, result.data.commands, "Nothing of the job remains");
  }),
);

async function queueCommands(
  context: Context<AppEnv>,
  items: readonly unknown[],
  none: string,
): Promise<Response> {
  const commands = items.map((command) => TransformQueueMessageSchema.parse(command));
  if (commands.length === 0) {
    return jsonError(none, 409);
  }
  // Local items wait for the client-side transcoder; they never fall back to Containers.
  const queued = commands.filter((command) => command.executor === "cloud");
  if (queued.length) {
    await callerLibrary(context).dispatchCloud();
  }
  return Response.json({
    ok: true,
  });
}

// Removes a finished or local-transcode job from import history, discarding unfinished files
// while preserving already-imported entities.
library.delete(
  "/jobs/:jobId",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ param: jobParam })(async (context, { param }) => {
    const result = await callerLibrary(context).removeJob(param.jobId);
    if (!result.ok) {
      return failureResponse(result);
    }
    const { deletedSourceFileIds, removed } = result.data;
    // Remove discarded upload records from D1 so they cannot be re-committed (skip empty batch).
    if (deletedSourceFileIds.length > 0) {
      await batch(
        context.env.ACCOUNTS,
        deletedSourceFileIds.map((sourceFileId) =>
          deleteUpload.bindParams({
            sourceFileId,
            userId: context.var.principal.user.id,
          }),
        ),
      );
    }
    return context.json({
      ok: true,
      data: {
        removed,
      },
    });
  }),
);
