import { Hono } from "hono";
import { defineMiddleware } from "hono/handler";
import { z } from "zod";

import { libraryName, replaceSetupInvitation } from "../auth/accounts.ts";
import { defineAppHandler, type AppEnv } from "../auth/principal.ts";
import { resultResponse } from "../library/result.ts";
import { jsonError, randomToken, secretsMatch, sha256 } from "../utils.ts";
import { diagnosticError } from "./diagnostics.ts";
import { structuredLog } from "./observability.ts";
import { clientAddress, rateLimitedResponse, withinRateLimit } from "./rate-limit.ts";
import { mediaTransformReadiness } from "./readiness.ts";

const SETUP_LINK_MILLIS = 24 * 60 * 60 * 1_000;

/**
 * Admits a request that presents the named deployment secret as its bearer token. Without the
 * secret the routes do not exist.
 */
function requireSecret(name: "BOOTSTRAP_TOKEN" | "MIGRATION_IMPORT_TOKEN") {
  return defineMiddleware<AppEnv>(async (context, next) => {
    const secret = context.env[name]?.trim();
    if (!secret) {
      return jsonError("Not found", 404);
    }
    // Only failed attempts count. Past the limit, the address is refused even with the right
    // secret for a minute, so guessing cannot continue between refusals.
    const address = clientAddress(context.req.raw);
    const blocked = `rate-limit:internal:${address}`;
    if (await context.env.LIBRARY_CACHE.get(blocked)) {
      return rateLimitedResponse();
    }
    if (!(await secretsMatch(context.req.header("authorization") ?? "", `Bearer ${secret}`))) {
      if (!(await withinRateLimit(context.env, "RATE_LIMIT_INTERNAL", `internal:${address}`))) {
        await context.env.LIBRARY_CACHE.put(blocked, "1", { expirationTtl: 60 });
        console.warn(structuredLog("warn", "internal.rate_limited", { errorCode: name }));
        return rateLimitedResponse();
      }
      return jsonError("Unauthorized", 401);
    }
    await next();
    return undefined;
  });
}

/** Endpoints for the deployment and the migration tool, never for clients. */
export const internal = new Hono<AppEnv>();

const deployment = requireSecret("BOOTSTRAP_TOKEN");

internal.get("/transcoder/healthz", deployment, async (context) => {
  try {
    const container = context.env.TRANSCODERS.getByName("deployment-health-check");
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
internal.post("/setup-link", deployment, async (context) => {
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

const DeploymentReadinessRequestSchema = z.object({
  releaseId: z.string().trim().min(1),
  state: z.enum(["ready", "degraded"]),
  message: z.string().optional(),
});

const DeploymentReleasesRequestSchema = z.object({
  deploymentId: z.string().trim().min(1),
  releases: z.record(z.string(), z.string()),
});

internal.post(
  "/deployment/readiness",
  deployment,
  defineAppHandler({ json: DeploymentReadinessRequestSchema })(async (context, { json }) => {
    const { releaseId, state, message } = json;
    if (releaseId !== context.env.RELEASE_ID) {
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
        state,
        releaseId,
        state === "ready" ? releaseId : null,
        message?.slice(0, 500) ?? null,
        now,
        state === "ready" ? now : null,
        now,
      )
      .run();
    console.info(
      structuredLog("info", "deployment.readiness_updated", {
        capability: "mediaTransform",
        releaseId,
        state,
      }),
    );
    return context.json({
      ok: true,
      data: await mediaTransformReadiness(context.env),
    });
  }),
);

internal.post(
  "/deployment/releases",
  deployment,
  defineAppHandler({ json: DeploymentReleasesRequestSchema })(async (context, { json }) => {
    const { deploymentId } = json;
    const releases = Object.entries(json.releases).filter(
      ([component, releaseId]) =>
        /^[a-z][a-zA-Z]*$/u.test(component) && /^[a-f0-9]{64}$/u.test(releaseId),
    );
    if (releases.length === 0) {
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
    return context.json({
      ok: true,
      data: {
        deploymentId,
        releases: Object.fromEntries(releases),
      },
    });
  }),
);

internal.get("/deployment/releases", deployment, async (context) => {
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

const importer = requireSecret("MIGRATION_IMPORT_TOKEN");

/** The ID of an account, which every entity of an import into its library names. */
internal.get("/import/users/:username", importer, async (context) => {
  const user = await context.env.ACCOUNTS.prepare(
    "SELECT id, username FROM users WHERE username = ?",
  )
    .bind(context.req.param("username"))
    .first<{ id: string; username: string }>();
  return user ? context.json({ ok: true, data: user }) : jsonError("Unknown account", 404);
});

/** Applies one batch of an import into an account's library; see docs/IMPORT.md. */
internal.post("/import/users/:userId/library", importer, async (context) => {
  const idempotencyKey = context.req.header("idempotency-key");
  if (!idempotencyKey || idempotencyKey.length > 256) {
    return jsonError("A valid idempotency-key is required", 400);
  }
  const userId = context.req.param("userId");
  const name = await libraryName(context.env.ACCOUNTS, userId);
  if (!name) {
    return jsonError("Unknown account", 404);
  }
  let batch: unknown;
  try {
    batch = await context.req.json();
  } catch {
    return jsonError("The batch is not JSON", 400);
  }
  const library = context.env.LIBRARIES.getByName(name);
  return resultResponse(
    await library.importLibraryBatch({ batchId: idempotencyKey, userId, batch }),
  );
});
