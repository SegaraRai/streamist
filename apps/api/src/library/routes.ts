import { TransformQueueMessageSchema, encodeBase64UrlJson } from "@streamist/core";
import { Hono, type Context } from "hono";

import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import { requireMediaTransform } from "../ops/readiness.ts";
import { jsonError } from "../utils.ts";
import { callerLibrary, libraryHeaders, libraryUrl } from "./caller.ts";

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
  const revisionResponse = await callerLibrary(context).fetch("https://library.internal/revision");
  const data = await revisionResponse.json<{ data?: { revision?: number } }>();
  return context.json({ ok: true, data: sessionData(context, data.data?.revision ?? 0) });
});

session.get("/bootstrap", authenticate, requireScope("library:read"), async (context) => {
  const startedAt = performance.now();
  const snapshotResponse = await callerLibrary(context).fetch(libraryUrl(context, "/snapshot"), {
    headers: libraryHeaders(context),
  });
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

for (const path of ["/snapshot", "/sync", "/jobs"] as const) {
  library.get(path, requireScope("library:read"), (context) =>
    callerLibrary(context).fetch(libraryUrl(context, path, new URL(context.req.url).search), {
      headers: libraryHeaders(context),
    }),
  );
}

library.get("/tracks/:trackId/:part{analysis|details}", requireScope("library:read"), (context) =>
  callerLibrary(context).fetch(
    libraryUrl(
      context,
      `/tracks/${encodeURIComponent(context.req.param("trackId"))}/${context.req.param("part")}`,
    ),
    { headers: libraryHeaders(context) },
  ),
);

library.get("/playback", requireScope("library:read"), (context) => {
  const url = new URL("/playback", "https://library.internal");
  url.search = new URL(context.req.url).search;
  return callerLibrary(context).fetch(url, { headers: context.req.raw.headers });
});

library.get("/jobs/:jobId", requireScope("library:read"), (context) =>
  callerLibrary(context).fetch(
    libraryUrl(context, `/jobs/${encodeURIComponent(context.req.param("jobId"))}`),
    { headers: libraryHeaders(context) },
  ),
);

library.post("/jobs/:jobId/retry", requireScope("library:write"), async (context) => {
  const unavailable = await requireMediaTransform(context.env);
  if (unavailable) {
    return unavailable;
  }
  const response = await callerLibrary(context).fetch(
    `https://library.internal/internal/jobs/${context.req.param("jobId")}/retry`,
    { method: "POST" },
  );
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ data?: { commands?: unknown[] } }>();
  const retried = (body.data?.commands ?? []).map((command) =>
    TransformQueueMessageSchema.parse(command),
  );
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
