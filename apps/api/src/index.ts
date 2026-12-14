import { Container, getContainer, type StopParams } from "@cloudflare/containers";
import {
  CreateMediaLinksRequestSchema,
  ProfileIdSchema,
  TransformQueueMessageSchema,
  encodeBase64UrlJson,
} from "@streamist/core";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

import { libraryName, replaceSetupInvitation } from "./auth/accounts.ts";
import { auth, authenticatedUser, bearerGrant, requireSession } from "./auth/auth.ts";
import { oauth, oauthAuthorizationServerMetadata } from "./auth/oauth.ts";
import { applicationOrigins, applyApiSecurityHeaders, isTrustedWrite } from "./auth/security.ts";
import type { Env, SessionUser, TransformQueueMessage } from "./env.ts";
import { localTransforms } from "./jobs/local-transforms.ts";
import { serveMcp } from "./mcp.ts";
import { attachmentDisposition, createR2Signer } from "./media/storage.ts";
import { runScheduledBackups } from "./ops/backups.ts";
import { diagnosticError } from "./ops/diagnostics.ts";
import { management } from "./ops/management.ts";
import {
  operationContext,
  operationHeaders,
  recordOperation,
  shouldLogCompletedRequest,
  structuredLog,
  type OperationContext,
} from "./ops/observability.ts";
import { mediaTransformReadiness, requireMediaTransform } from "./ops/readiness.ts";
import { cleanupStaleUploads, uploads } from "./uploads/uploads.ts";
import { jsonError, randomToken, sha256 } from "./utils.ts";

export { TransformWorkflow } from "./jobs/workflow.ts";
export { LibraryDurableObject } from "./library/durable-object.ts";

const SETUP_LINK_MILLIS = 24 * 60 * 60 * 1_000;

export class Transcoder extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "2m";

  constructor(ctx: Container<Env>["ctx"], env: Env) {
    super(ctx, env);

    // One vCPU: encode ranges one at a time, and refuse sources that cannot finish within the
    // 900 s job timeout (about 0.04 CPU seconds per second of audio).
    this.envVars = {
      RELEASE_ID: env.TRANSCODER_RELEASE_ID ?? "local",
      MAX_CONCURRENCY: "1",
      AUDIO_WORKERS: "1",
      MAX_AUDIO_SECONDS: "14400",
    };
  }

  override onStart(): void {
    console.info(structuredLog("info", "container.started"));
  }

  override onStop(params: StopParams): void {
    console.info(
      structuredLog("info", "container.stopped", {
        exitCode: params.exitCode,
        reason: params.reason,
      }),
    );
  }

  override onError(error: unknown): never {
    console.error(structuredLog("error", "container.failed", diagnosticError(error)));
    throw error;
  }
}

type Variables = { user: SessionUser; operation: OperationContext };

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use("*", async (context, next) => {
  const operation = operationContext(context.req.raw);
  context.set("operation", operation);
  if (
    (context.req.path.startsWith("/api/") || context.req.path.startsWith("/oauth/request/")) &&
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
    return new Response(response.body, { status: response.status, headers });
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
        operation: `${context.req.method} ${context.req.path}`,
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

app.get("/healthz", (context) =>
  context.json(
    {
      ok: true,
      service: "streamist-api",
      stage: context.env.STAGE,
      releaseId: context.env.RELEASE_ID,
    },
    200,
    { "cache-control": "no-store" },
  ),
);

app.get("/.well-known/oauth-authorization-server", (context) =>
  context.json(oauthAuthorizationServerMetadata(context.env.APP_ORIGIN), 200, {
    "cache-control": "public, max-age=3600",
  }),
);

app.get("/.well-known/oauth-protected-resource/mcp", (c) =>
  c.json({
    resource: new URL("/mcp", c.env.APP_ORIGIN).href,
    authorization_servers: [c.env.APP_ORIGIN],
    scopes_supported: ["library.read", "library", "offline_access"],
    bearer_methods_supported: ["header"],
  }),
);

app.all("/mcp", async (c) => {
  const origin = c.env.APP_ORIGIN;
  const source = c.req.header("Origin");
  if (
    source !== undefined &&
    !applicationOrigins(origin, c.env.DEVELOPMENT_ORIGIN).includes(source)
  ) {
    return jsonError("Untrusted request origin", 403);
  }
  const grant = await bearerGrant(c.req.raw, c.env, true);
  if (!grant) {
    return new Response(null, {
      status: 401,
      headers: {
        "WWW-Authenticate":
          'Bearer resource_metadata="' +
          new URL("/.well-known/oauth-protected-resource/mcp", origin).href +
          '"',
        "Cache-Control": "no-store",
      },
    });
  }
  if (c.req.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  return serveMcp(c.req.raw, {
    origin,
    token: c.req.header("Authorization")!.slice(7),
    edit: grant.edit,
    transport: async (url, init) => app.request(url.href, init, c.env),
  });
});

app.get("/.well-known/assetlinks.json", (context) => {
  const fingerprints = context.env.ANDROID_CERT_SHA256?.split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  if (!fingerprints?.length) {
    return jsonError("Android App Link is not configured", 404);
  }
  return context.json(
    [
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: context.env.ANDROID_PACKAGE_NAME,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ],
    200,
    { "cache-control": "public, max-age=3600" },
  );
});

app.get("/internal/transcoder/healthz", async (context) => {
  const token = context.env.BOOTSTRAP_TOKEN?.trim();
  if (!token) {
    return jsonError("Container health check is disabled", 404);
  }
  if (context.req.header("authorization") !== `Bearer ${token}`) {
    return jsonError("Unauthorized", 401);
  }
  try {
    const container = getContainer(context.env.Transcoder, "deployment-health-check");
    const response = await container.fetch("http://container/healthz");
    if (!response.ok) {
      console.error(
        structuredLog("error", "container.health_failed", {
          outcome: String(response.status),
        }),
      );
      return jsonError("Transcoder is unhealthy", 503);
    }
    console.info(structuredLog("info", "container.health_succeeded"));
    const health: { releaseId?: string } = await response
      .json<{ releaseId?: string }>()
      .catch(() => ({}));
    return context.json({
      ok: true,
      service: "streamist-transcoder",
      releaseId: health.releaseId ?? null,
    });
  } catch (error) {
    console.error(structuredLog("error", "container.health_failed", diagnosticError(error)));
    return jsonError("Transcoder is unavailable", 503);
  }
});

// Issues the single-use link that creates the instance owner. The deploy script calls it, so
// the bootstrap token itself never reaches a browser. Refused once the owner exists.
app.post("/internal/setup-link", async (context) => {
  const token = context.env.BOOTSTRAP_TOKEN?.trim();
  if (!token || context.req.header("authorization") !== `Bearer ${token}`) {
    return jsonError("Unauthorized", 401);
  }
  const code = randomToken();
  const expiresAt = Date.now() + SETUP_LINK_MILLIS;
  const [clear, insert] = replaceSetupInvitation;
  const [, inserted] = await context.env.ACCOUNTS.batch([
    context.env.ACCOUNTS.prepare(clear),
    context.env.ACCOUNTS.prepare(insert).bind(await sha256(code), expiresAt),
  ]);
  if (!inserted?.meta.changes) {
    return jsonError("The instance already has an owner", 409);
  }
  return context.json({
    url: `${context.env.APP_ORIGIN}/register#code=${encodeURIComponent(code)}`,
    expiresAt,
  });
});

app.post("/internal/deployment/readiness", async (context) => {
  const token = context.env.BOOTSTRAP_TOKEN?.trim();
  if (!token || context.req.header("authorization") !== `Bearer ${token}`) {
    return jsonError("Unauthorized", 401);
  }
  const body = await context.req.json<{
    releaseId?: string;
    state?: "ready" | "degraded";
    message?: string;
  }>();
  const releaseId = body.releaseId?.trim();
  if (
    !releaseId ||
    releaseId !== context.env.RELEASE_ID ||
    !body.state ||
    !["ready", "degraded"].includes(body.state)
  ) {
    return jsonError("Readiness update does not match the active release", 409);
  }
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO deployment_readiness
       (capability, state, target_release_id, ready_release_id, message, started_at, ready_at, updated_at)
     VALUES ('mediaTransform', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(capability) DO UPDATE SET
       state = excluded.state,
       target_release_id = excluded.target_release_id,
       ready_release_id = excluded.ready_release_id,
       message = excluded.message,
       started_at = CASE
         WHEN deployment_readiness.target_release_id = excluded.target_release_id
         THEN deployment_readiness.started_at ELSE excluded.started_at END,
       ready_at = excluded.ready_at,
       updated_at = excluded.updated_at`,
  )
    .bind(
      body.state,
      releaseId,
      body.state === "ready" ? releaseId : null,
      body.message?.slice(0, 500) ?? null,
      now,
      body.state === "ready" ? now : null,
      now,
    )
    .run();
  console.info(
    structuredLog("info", "deployment.readiness_updated", {
      capability: "mediaTransform",
      releaseId,
      state: body.state,
    }),
  );
  return context.json({ ok: true, data: await mediaTransformReadiness(context.env) });
});

app.post("/internal/deployment/releases", async (context) => {
  const token = context.env.BOOTSTRAP_TOKEN?.trim();
  if (!token || context.req.header("authorization") !== `Bearer ${token}`) {
    return jsonError("Unauthorized", 401);
  }
  const body = await context.req.json<{
    deploymentId?: string;
    releases?: Record<string, string>;
  }>();
  const deploymentId = body.deploymentId?.trim();
  const releases = Object.entries(body.releases ?? {}).filter(
    ([component, releaseId]) =>
      /^[a-z][a-zA-Z]*$/u.test(component) && /^[a-f0-9]{64}$/u.test(releaseId),
  );
  if (!deploymentId || releases.length === 0) {
    return jsonError("Invalid deployment release marker", 400);
  }
  const now = Date.now();
  await context.env.ACCOUNTS.batch(
    releases.map(([component, releaseId]) =>
      context.env.ACCOUNTS.prepare(
        `INSERT INTO deployment_releases (component, release_id, deployment_id, deployed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(component) DO UPDATE SET
           release_id = excluded.release_id,
           deployment_id = excluded.deployment_id,
           deployed_at = excluded.deployed_at`,
      ).bind(component, releaseId, deploymentId.slice(0, 200), now),
    ),
  );
  return context.json({ ok: true, data: { deploymentId, releases: Object.fromEntries(releases) } });
});

app.get("/internal/deployment/releases", async (context) => {
  const token = context.env.BOOTSTRAP_TOKEN?.trim();
  if (!token || context.req.header("authorization") !== `Bearer ${token}`) {
    return jsonError("Unauthorized", 401);
  }
  const result = await context.env.ACCOUNTS.prepare(
    "SELECT component, release_id, deployment_id, deployed_at FROM deployment_releases",
  ).all<{
    component: string;
    release_id: string;
    deployment_id: string;
    deployed_at: number;
  }>();
  return context.json({
    ok: true,
    data: Object.fromEntries(
      result.results.map((row) => [
        row.component,
        {
          releaseId: row.release_id,
          deploymentId: row.deployment_id,
          deployedAt: new Date(row.deployed_at).toISOString(),
        },
      ]),
    ),
  });
});

app.route("/api/auth", auth);

app.route("/oauth", oauth);

app.use("/api/library/*", async (context, next) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  context.set("user", user);
  await next();
  return context.res;
});

app.use("/api/uploads/*", async (context, next) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  context.set("user", user);
  await next();
  return context.res;
});

app.use("/api/manage/*", async (context, next) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  context.set("user", user);
  await next();
  return context.res;
});

app.use("/api/system/*", async (context, next) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  context.set("user", user);
  await next();
  return context.res;
});

app.get("/api/system/readiness", async (context) => {
  const capability = await mediaTransformReadiness(context.env);
  return context.json({
    ok: true,
    data: {
      releaseId: capability.releaseId,
      ready: capability.available,
      capabilities: {
        mediaTransform: {
          available: capability.available,
          state: capability.state,
          message: capability.message,
          startedAt: capability.startedAt,
          readyAt: capability.readyAt,
          updatedAt: capability.updatedAt,
        },
      },
    },
  });
});

app.get("/api/session", async (context) => {
  const user = await authenticatedUser(context.req.raw, context.env);
  if (!user) {
    return jsonError("Authentication required", 401);
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const revisionResponse = await library.fetch("https://library.internal/revision");
  const data = await revisionResponse.json<{ data?: { revision?: number } }>();
  return context.json({
    ok: true,
    data: {
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        locale: user.locale,
        closedAt: null,
        revision: data.data?.revision ?? 0,
        createdAt: new Date(user.createdAt).toISOString(),
        updatedAt: new Date(user.updatedAt).toISOString(),
      },
      revision: data.data?.revision ?? 0,
    },
  });
});

app.get("/api/bootstrap", async (context) => {
  const startedAt = performance.now();
  const user = await authenticatedUser(context.req.raw, context.env);
  const authenticatedAt = performance.now();
  if (!user) {
    return jsonError("Authentication required", 401);
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const snapshotResponse = await library.fetch(
    `https://library.internal/snapshot?userId=${encodeURIComponent(user.id)}`,
    {
      headers: profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName),
    },
  );
  if (!snapshotResponse.ok) {
    return snapshotResponse;
  }
  const finishedAt = performance.now();
  const session = {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      locale: user.locale,
      closedAt: null,
      revision: Number(snapshotResponse.headers.get("x-streamist-revision") ?? 0),
      createdAt: new Date(user.createdAt).toISOString(),
      updatedAt: new Date(user.updatedAt).toISOString(),
    },
    revision: Number(snapshotResponse.headers.get("x-streamist-revision") ?? 0),
  };
  const headers = new Headers(snapshotResponse.headers);
  headers.set("x-streamist-session", encodeBase64UrlJson(session));
  const snapshotTiming = headers.get("server-timing");
  const bootstrapTiming = [
    `auth;dur=${(authenticatedAt - startedAt).toFixed(1)}`,
    `library;dur=${(finishedAt - authenticatedAt).toFixed(1)}`,
  ].join(", ");
  headers.set(
    "server-timing",
    snapshotTiming ? `${bootstrapTiming}, ${snapshotTiming}` : bootstrapTiming,
  );
  return new Response(snapshotResponse.body, { status: snapshotResponse.status, headers });
});

for (const [method, path, target] of [
  ["GET", "/api/library/snapshot", "/snapshot"],
  ["GET", "/api/library/sync", "/sync"],
  ["GET", "/api/library/jobs", "/jobs"],
] as const) {
  app.on(method, path, async (context) => {
    const user = context.get("user");
    const library = context.env.LIBRARIES.getByName(user.durableObjectName);
    const source = new URL(context.req.url);
    const url = new URL(target, "https://library.internal");
    url.search = source.search;
    url.searchParams.set("userId", user.id);
    const init: RequestInit = {
      method: context.req.method,
      headers: profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName),
    };
    if (context.req.method !== "GET") {
      init.body = context.req.raw.body;
    }
    return library.fetch(url, init);
  });
}

app.get("/api/library/tracks/:trackId/:part{analysis|details}", async (context) => {
  const user = context.get("user");
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const url = new URL(
    `/tracks/${encodeURIComponent(context.req.param("trackId"))}/${context.req.param("part")}`,
    "https://library.internal",
  );
  url.searchParams.set("userId", user.id);
  return library.fetch(url, {
    headers: profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName),
  });
});

app.get("/api/library/playback", async (context) => {
  const user = context.get("user");
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const url = new URL("/playback", "https://library.internal");
  url.search = new URL(context.req.url).search;
  return library.fetch(url, { headers: context.req.raw.headers });
});

function nativeLibraryHeaders(headers: Headers, origin: string): Headers {
  const forwarded = new Headers(headers);
  if (forwarded.get("sec-streamist-native") === "1") {
    forwarded.set("x-streamist-media-origin", origin);
  }
  return forwarded;
}

function requestedProfileId(request: Request): string | null {
  const header = request.headers.get("x-streamist-profile");
  if (header && ProfileIdSchema.safeParse(header).success) {
    return header;
  }
  const cookie = request.headers.get("cookie") ?? "";
  const encoded = cookie
    .split(";")
    .map((value) => value.trim().split("="))
    .find(([name]) => name === "streamist_profile")?.[1];
  if (!encoded) {
    return null;
  }
  try {
    const candidate = decodeURIComponent(encoded);
    return ProfileIdSchema.safeParse(candidate).success ? candidate : null;
  } catch {
    return null;
  }
}

function profileLibraryHeaders(request: Request, origin: string, ownerName: string): Headers {
  const headers = nativeLibraryHeaders(request.headers, origin);
  const profileId = requestedProfileId(request);
  if (profileId) {
    headers.set("x-streamist-profile", profileId);
  }
  headers.set("x-streamist-owner-name", ownerName);
  return headers;
}

app.post("/api/library/jobs/:jobId/retry", async (context) => {
  const unavailable = await requireMediaTransform(context.env);
  if (unavailable) {
    return unavailable;
  }
  const user = context.get("user");
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const response = await library.fetch(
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

app.get("/api/library/jobs/:jobId", async (context) => {
  const user = context.get("user");
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  return library.fetch(
    `https://library.internal/jobs/${encodeURIComponent(context.req.param("jobId"))}`,
    { headers: profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName) },
  );
});

app.route("/api/uploads/local-jobs", localTransforms);

app.route("/api/uploads", uploads);

app.route("/api/manage", management);

app.post("/internal/migrations/library", async (context) => {
  if (!context.env.MIGRATION_IMPORT_TOKEN) {
    return jsonError("Migration import is disabled", 404);
  }
  const authorization = context.req.header("authorization");
  if (authorization !== `Bearer ${context.env.MIGRATION_IMPORT_TOKEN}`) {
    return jsonError("Unauthorized", 401);
  }
  const idempotencyKey = context.req.header("idempotency-key");
  if (!idempotencyKey || idempotencyKey.length > 256) {
    return jsonError("A valid idempotency-key is required", 400);
  }
  const body = await context.req.json<{ userId?: string; entities?: unknown[] }>();
  if (!body.userId || !Array.isArray(body.entities)) {
    return jsonError("Invalid batch", 400);
  }
  const name = await libraryName(context.env.ACCOUNTS, body.userId);
  if (!name) {
    return jsonError("Unknown account", 404);
  }
  const library = context.env.LIBRARIES.getByName(name);
  return library.fetch("https://library.internal/internal/migrations/library", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ batchId: idempotencyKey, ...body }),
  });
});

const MEDIA_LINK_SECONDS = 15 * 60;
const ResolvedMediaLinksSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    links: z.array(
      z.object({
        path: z.string(),
        objectKey: z.string(),
        filename: z.string(),
        mediaType: z.string(),
        byteSize: z.number().nullable(),
      }),
    ),
  }),
});

app.post("/api/media/links", async (context) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  const parsed = CreateMediaLinksRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return jsonError("Invalid media link request", 400);
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const target = new URL("https://library.internal/media-links");
  target.searchParams.set("userId", user.id);
  const headers = new Headers(
    profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName),
  );
  headers.set("content-type", "application/json");
  const resolved = await library.fetch(target, {
    method: "POST",
    headers,
    body: JSON.stringify(parsed.data),
  });
  if (!resolved.ok) {
    return resolved;
  }
  const { links } = ResolvedMediaLinksSchema.parse(await resolved.json()).data;
  const sign = createR2Signer(context.env);
  const expiresAt = new Date(Date.now() + MEDIA_LINK_SECONDS * 1000).toISOString();
  return context.json({
    ok: true as const,
    data: {
      links: await Promise.all(
        links.map(async ({ objectKey, ...link }) => ({
          ...link,
          url: await sign(objectKey, "GET", {
            expiresSeconds: MEDIA_LINK_SECONDS,
            responseContentDisposition: attachmentDisposition(link.filename),
            responseContentType: link.mediaType,
          }),
          expiresAt,
        })),
      ),
    },
  });
});

app.get("/media/*", async (context) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const incoming = new URL(context.req.url);
  const target = new URL(`${incoming.pathname}${incoming.search}`, "https://library.internal");
  target.searchParams.set("userId", user.id);
  return library.fetch(target, {
    headers: profileLibraryHeaders(context.req.raw, context.env.APP_ORIGIN, user.displayName),
  });
});

app.notFound(() => jsonError("Not found", 404));

app.onError((error, context) => {
  console.error(
    structuredLog("error", "request.failed", {
      correlationId: context.get("operation")?.correlationId,
      operation: `${context.req.method} ${context.req.path}`,
      errorCode: error.name,
    }),
  );
  const response = jsonError("Internal server error", 500);
  const headers = new Headers(response.headers);
  applyApiSecurityHeaders(headers);
  const operation = context.get("operation");
  if (operation) {
    for (const [name, value] of operationHeaders(operation)) {
      headers.set(name, value);
    }
  }
  return new Response(response.body, { status: response.status, headers });
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<TransformQueueMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const parsed = TransformQueueMessageSchema.safeParse(message.body);
      if (!parsed.success) {
        console.error(structuredLog("error", "queue.invalid_message"));
        message.ack();
        continue;
      }
      if (parsed.data.executor === "local") {
        console.warn(
          structuredLog("warn", "queue.local_command_skipped", {
            jobId: parsed.data.jobId,
            itemId: parsed.data.itemId,
          }),
        );
        message.ack();
        continue;
      }
      const readiness = await mediaTransformReadiness(env);
      if (!readiness.available) {
        console.warn(
          structuredLog("warn", "queue.media_transform_not_ready", {
            releaseId: readiness.releaseId,
            jobId: parsed.data.jobId,
            itemId: parsed.data.itemId,
          }),
        );
        message.retry({ delaySeconds: 60 });
        continue;
      }
      try {
        const workflow = await env.TRANSFORM_WORKFLOW.create({
          // A redelivered queue message may legitimately start another workflow.
          // The Durable Object lease is the idempotency boundary; a fixed Workflow
          // instance id would make duplicate deliveries retry forever.
          id: crypto.randomUUID(),
          params: parsed.data,
          retention: { successRetention: "7 days", errorRetention: "30 days" },
        });
        console.info(
          structuredLog("info", "queue.dispatched", {
            workflowInstanceId: workflow.id,
            jobId: parsed.data.jobId,
            itemId: parsed.data.itemId,
            sourceFileId: parsed.data.sourceFileId,
          }),
        );
        message.ack();
      } catch (error) {
        console.error(
          structuredLog("error", "queue.dispatch_failed", {
            ...diagnosticError(error),
            jobId: parsed.data.jobId,
            itemId: parsed.data.itemId,
          }),
        );
        message.retry({ delaySeconds: 60 });
      }
    }
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const now = Date.now();
    await env.ACCOUNTS.batch([
      env.ACCOUNTS.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
      env.ACCOUNTS.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
      env.ACCOUNTS.prepare("DELETE FROM oauth_authorization_requests WHERE expires_at <= ?").bind(
        now,
      ),
      env.ACCOUNTS.prepare("DELETE FROM oauth_authorization_codes WHERE expires_at <= ?").bind(now),
      env.ACCOUNTS.prepare("DELETE FROM oauth_access_tokens WHERE expires_at <= ?").bind(now),
      env.ACCOUNTS.prepare("DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?").bind(now),
    ]);
    await cleanupStaleUploads(env);
    if (controller.cron === "15 3 * * *") {
      await runScheduledBackups(env, controller.scheduledTime);
    }
  },
};
