import { Hono } from "hono";

import packageJson from "../../package.json" with { type: "json" };
import { advertisedDpopAlgorithms } from "../auth/dpop.ts";
import { oauthAuthorizationServerMetadata } from "../auth/oauth.ts";
import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import { mediaTransformReadiness } from "./readiness.ts";

/** Health, discovery documents and instance capabilities. */
export const system = new Hono<AppEnv>();

system.get("/healthz", (context) =>
  context.json(
    {
      ok: true,
      service: "streamist-api",
      version: packageJson.version,
      stage: context.env.STAGE,
      releaseId: context.env.RELEASE_ID,
    },
    200,
    {
      "cache-control": "no-store",
    },
  ),
);

system.get("/.well-known/oauth-authorization-server", async (context) =>
  context.json(
    oauthAuthorizationServerMetadata(context.env.APP_ORIGIN, await advertisedDpopAlgorithms()),
    200,
    {
      "cache-control": "public, max-age=3600",
    },
  ),
);

system.get("/api/system/readiness", authenticate, requireScope("library:read"), async (context) => {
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
