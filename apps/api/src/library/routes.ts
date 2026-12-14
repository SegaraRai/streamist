import { TransformQueueMessageSchema, encodeBase64UrlJson } from "@streamist/core";
import { Hono, type Context } from "hono";

import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import { jsonError } from "../utils.ts";
import { callerLibrary, libraryCaller } from "./caller.ts";
import { failureResponse, resultResponse } from "./result.ts";

function sessionData(context: Context<AppEnv>, revision: number) {
  const { user } = context.var.principal;
  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      locale: user.locale,
      closedAt: null,
      revision,
      createdAt: new Date(user.createdAt).toISOString(),
      updatedAt: new Date(user.updatedAt).toISOString(),
    },
    revision,
  };
}

/** The signed-in account, alone or together with the first library snapshot. */
export const session = new Hono<AppEnv>();

session.get("/session", authenticate, requireScope("account:read"), async (context) => {
  const revision = await callerLibrary(context).revision();
  return context.json({ ok: true, data: sessionData(context, revision) });
});

session.get("/bootstrap", authenticate, requireScope("library:read"), async (context) => {
  const startedAt = performance.now();
  const snapshotResponse = await callerLibrary(context).snapshot(libraryCaller(context));
  if (!snapshotResponse.ok) {
    return snapshotResponse;
  }
  const finishedAt = performance.now();
  const revision = Number(snapshotResponse.headers.get("x-streamist-revision") ?? 0);
  const headers = new Headers(snapshotResponse.headers);
  headers.set("x-streamist-session", encodeBase64UrlJson(sessionData(context, revision)));
  const snapshotTiming = headers.get("server-timing");
  const libraryTiming = `library;dur=${(finishedAt - startedAt).toFixed(1)}`;
  headers.set(
    "server-timing",
    snapshotTiming ? `${libraryTiming}, ${snapshotTiming}` : libraryTiming,
  );
  return new Response(snapshotResponse.body, { status: snapshotResponse.status, headers });
});

/** Reading the library, its jobs and live playback. */
export const library = new Hono<AppEnv>();

library.use("*", authenticate);

library.get("/snapshot", requireScope("library:read"), (context) =>
  callerLibrary(context).snapshot(libraryCaller(context)),
);

library.get("/sync", requireScope("library:read"), async (context) =>
  resultResponse(
    await callerLibrary(context).sync(libraryCaller(context), {
      after: context.req.query("after"),
      limit: context.req.query("limit"),
    }),
  ),
);

library.get("/jobs", requireScope("library:read"), async (context) =>
  resultResponse(
    await callerLibrary(context).jobs({
      limit: context.req.query("limit"),
      cursor: context.req.query("cursor"),
    }),
  ),
);

library.get("/tracks/:trackId/analysis", requireScope("library:read"), async (context) =>
  resultResponse(
    await callerLibrary(context).trackAnalysis(
      libraryCaller(context),
      context.req.param("trackId"),
    ),
  ),
);

library.get("/tracks/:trackId/details", requireScope("library:read"), async (context) =>
  resultResponse(
    await callerLibrary(context).trackDetails(libraryCaller(context), context.req.param("trackId")),
  ),
);

// A WebSocket upgrade cannot cross RPC, so playback alone is forwarded as a request.
library.get("/playback", requireScope("library:read"), (context) => {
  const url = new URL("/playback", "https://library.internal");
  url.search = new URL(context.req.url).search;
  return callerLibrary(context).fetch(url, { headers: context.req.raw.headers });
});

library.get("/jobs/:jobId", requireScope("library:read"), async (context) =>
  resultResponse(
    await callerLibrary(context).job(libraryCaller(context), context.req.param("jobId")),
  ),
);

library.post("/jobs/:jobId/retry", requireScope("library:write"), async (context) => {
  const unavailable = await requireMediaTransform(context.env);
  if (unavailable) {
    return unavailable;
  }
  const result = await callerLibrary(context).retryJob(context.req.param("jobId"));
  if (!result.ok) {
    return failureResponse(result);
  }
  const retried = result.data.commands.map((command) => TransformQueueMessageSchema.parse(command));
  if (retried.length === 0) {
    return jsonError("Retry produced no transform commands", 409);
  }
  // Local items return to pending for the client-side transcoder; never fall back to Containers.
  const commands = retried.filter((command) => command.executor === "cloud");
  for (let offset = 0; offset < commands.length; offset += 100) {
    await context.env.TRANSFORM_QUEUE.sendBatch(
      commands.slice(offset, offset + 100).map((command) => ({ body: command })),
    );
  }
  return context.json({ ok: true });
});
