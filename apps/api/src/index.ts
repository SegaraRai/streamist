import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";

import { auth } from "./auth/auth.ts";
import { oauth } from "./auth/oauth.ts";
import type { AppEnv } from "./auth/principal.ts";
import { applicationOrigins, applyApiSecurityHeaders, isTrustedWrite } from "./auth/security.ts";
import { localTransforms } from "./jobs/local-transforms.ts";
import { dispatchTransforms } from "./jobs/queue.ts";
import { plays } from "./library/play-routes.ts";
import { library, session } from "./library/routes.ts";
import { mcpRoutes } from "./mcp.ts";
import { media } from "./media/routes.ts";
import { limitPublicBody } from "./ops/body-limit.ts";
import { internal } from "./ops/internal.ts";
import { management } from "./ops/management.ts";
import {
  operationContext,
  operationHeaders,
  recordOperation,
  requestOperation,
  shouldLogCompletedRequest,
  structuredLog,
} from "./ops/observability.ts";
import { restore } from "./ops/restore.ts";
import { runScheduledMaintenance } from "./ops/scheduled.ts";
import { system } from "./ops/system.ts";
import { playback } from "./playback/routes.ts";
import { uploads } from "./uploads/uploads.ts";
import { jsonError } from "./utils.ts";

export { Transcoder, TranscoderContainer } from "./jobs/transcoder.ts";
export { TransformWorkflow } from "./jobs/workflow.ts";
export { LibraryDurableObject } from "./library/durable-object.ts";
export { LibraryQuerySandbox } from "./library/query-sandbox.ts";
export { BackupWorkflow } from "./ops/backup-workflow.ts";
export { PlaybackDurableObject } from "./playback/durable-object.ts";

export const app = new Hono<AppEnv>();

app.use("*", async (context, next) => {
  const operation = operationContext(context.req.raw);
  context.set("operation", operation);
  if (
    (context.req.path.startsWith("/api/") || context.req.path.startsWith("/oauth/request/")) &&
    // DBSC binding and renewal requests are issued by the browser itself and authenticated by a
    // device key signature over a server challenge rather than by Origin header.
    !context.req.path.startsWith("/api/auth/device-session") &&
    !isTrustedWrite(
      context.req.raw,
      applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN),
    )
  ) {
    const response = jsonError("Untrusted request origin", 403);
    const headers = new Headers(response.headers);
    applyApiSecurityHeaders(headers);
    for (const [name, value] of operationHeaders(operation)) {
      headers.set(name, value);
    }
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  }
  await next();
  if (context.req.header("upgrade")?.toLowerCase() !== "websocket") {
    context.header("x-correlation-id", operation.correlationId);
    if (context.req.path.startsWith("/api/")) {
      applyApiSecurityHeaders(context.res.headers);
    }
    const currentTiming = context.res.headers.get("server-timing");
    const totalTiming = `total;dur=${String(Math.max(0, Date.now() - operation.startedAt))}`;
    context.header(
      "server-timing",
      currentTiming ? `${currentTiming}, ${totalTiming}` : totalTiming,
    );
  }
  if (shouldLogCompletedRequest(context.req.path, context.res.status, operation.correlationId)) {
    console.info(
      recordOperation(operation, "request.completed", {
        operation: requestOperation(context.req.raw),
        outcome: String(context.res.status),
      }),
    );
  }
  return context.res;
});

app.use(
  "*",
  cors({
    origin: (origin, context) => {
      const allowed = applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN);
      return allowed.includes(origin) ? origin : context.env.APP_ORIGIN;
    },
    allowHeaders: ["authorization", "content-type", "range"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    exposeHeaders: ["content-length", "content-range", "etag"],
    credentials: true,
    maxAge: 86_400,
  }),
);

app.use("/api/auth/*", limitPublicBody);
app.use("/oauth/*", limitPublicBody);

app.route("/", system);
app.route(
  "/",
  mcpRoutes(async (request, env) => app.request(request, undefined, env)),
);
app.route("/internal/restore", restore);
app.route("/internal", internal);
app.route("/api/auth", auth);
app.route("/oauth", oauth);
app.route("/api", session);
app.route("/api/library", library);
app.route("/api/playback", playback);
app.route("/api/plays", plays);
app.route("/api/uploads/local-jobs", localTransforms);
app.route("/api/uploads", uploads);
app.route("/api/manage", management);
app.route("/", media);

app.notFound(() => jsonError("Not found", 404));

app.onError((error, context) => {
  const createResponse = () => {
    if (error instanceof HTTPException) {
      return error.res ?? jsonError(error.message || "Bad request", error.status);
    }
    console.error(
      structuredLog("error", "request.failed", {
        correlationId: context.get("operation")?.correlationId,
        operation: requestOperation(context.req.raw),
        errorCode: error.name,
      }),
    );
    return jsonError("Internal server error", 500);
  };
  const response = createResponse();
  const headers = new Headers(response.headers);
  applyApiSecurityHeaders(headers);
  const operation = context.get("operation");
  if (operation) {
    for (const [name, value] of operationHeaders(operation)) {
      headers.set(name, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    headers,
  });
});

export default {
  fetch: app.fetch,
  queue: dispatchTransforms,
  scheduled: runScheduledMaintenance,
};
