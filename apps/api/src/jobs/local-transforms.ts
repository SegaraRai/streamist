import {
  LocalTransformFailureRequestSchema,
  LocalTransformResultRequestSchema,
  TransformCommandSchema,
  TransformResultSchema,
  type TransformCommand,
} from "@streamist/core";
import { Hono } from "hono";

import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import type { Env, SessionUser } from "../env.ts";
import { createR2Signer } from "../media/storage.ts";
import { structuredLog } from "../ops/observability.ts";
import {
  mapContainerResult,
  mapContainerSourceMetadata,
  toContainerBatchRequest,
  verifyContainerObjects,
  type ContainerResult,
} from "./transform-contract.ts";

/**
 * Lets a client-side transcoder take the place of Containers for jobs committed with
 * `transcode: "local"`. The client never writes library state directly: it claims an item,
 * uploads to the signed artifact keys, and the result passes the same checks as Containers.
 */
export const localTransforms = new Hono<AppEnv>();

localTransforms.use("*", authenticate, requireScope("uploads"));

const LEASE_MILLIS = 6 * 60 * 60 * 1_000;
const SIGNED_URL_SECONDS = 6 * 60 * 60;

async function localCommands(env: Env, user: SessionUser, jobId: string) {
  const library = env.LIBRARIES.getByName(user.durableObjectName);
  const response = await library.fetch(
    `https://library.internal/internal/jobs/${encodeURIComponent(jobId)}/commands`,
    { method: "POST" },
  );
  if (!response.ok) {
    return null;
  }
  const body = await response.json<{
    data: { items: Array<{ status: string; command: unknown }> };
  }>();
  const items = body.data.items.map(({ status, command }) => ({
    status,
    command: TransformCommandSchema.parse(command),
  }));
  // Jobs from another account resolve to an empty set in this account's library.
  if (!items.length || items.some(({ command }) => command.userId !== user.id)) {
    return null;
  }
  return items.every(({ command }) => command.executor === "local") ? items : "cloud";
}

async function findCommand(
  env: Env,
  user: SessionUser,
  jobId: string,
  itemId: string,
): Promise<TransformCommand | Response> {
  const items = await localCommands(env, user, jobId);
  if (items === null) {
    return Response.json({ error: "job not found" }, { status: 404 });
  }
  if (items === "cloud") {
    return Response.json({ error: "job is transcoded by Containers" }, { status: 409 });
  }
  const item = items.find(({ command }) => command.itemId === itemId);
  return item?.command ?? Response.json({ error: "job item not found" }, { status: 404 });
}

localTransforms.get("/:jobId", async (context) => {
  const items = await localCommands(
    context.env,
    context.var.principal.user,
    context.req.param("jobId"),
  );
  if (items === null) {
    return context.json({ error: "job not found" }, 404);
  }
  if (items === "cloud") {
    return context.json({ error: "job is transcoded by Containers" }, 409);
  }
  return context.json({
    ok: true,
    data: {
      items: items.map(({ status, command }) => ({
        itemId: command.itemId,
        sourceFileId: command.sourceFileId,
        status,
      })),
    },
  });
});

localTransforms.post("/:jobId/items/:itemId/claim", async (context) => {
  const user = context.var.principal.user;
  const { jobId, itemId } = context.req.param();
  const command = await findCommand(context.env, user, jobId, itemId);
  if (command instanceof Response) {
    return command;
  }
  const owner = `local:${crypto.randomUUID()}`;
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const response = await library.fetch(
    `https://library.internal/internal/jobs/${encodeURIComponent(jobId)}/claim`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemId, owner, leaseMillis: LEASE_MILLIS }),
    },
  );
  if (!response.ok) {
    return context.json({ error: "claim failed" }, 503);
  }
  const claim = await response.json<{ claimed: boolean; fence: number; leaseExpiresAt: number }>();
  if (!claim.claimed) {
    return context.json({ error: "job item is already claimed or finished" }, 409);
  }
  const sign = createR2Signer(context.env);
  const outputUrls = new Map(
    await Promise.all(
      command.artifacts.map(
        async (artifact) =>
          [
            artifact.artifactId,
            await sign(artifact.destinationObjectKey, "PUT", {
              expiresSeconds: SIGNED_URL_SECONDS,
            }),
          ] as const,
      ),
    ),
  );
  const inputUrl = await sign(command.sourceObjectKey, "GET", {
    expiresSeconds: SIGNED_URL_SECONDS,
  });
  console.info(
    structuredLog("info", "local_transform.claimed", {
      userId: user.id,
      jobId,
      itemId,
      fence: claim.fence,
    }),
  );
  return context.json({
    ok: true,
    data: {
      owner,
      fence: claim.fence,
      leaseExpiresAt: claim.leaseExpiresAt,
      request: toContainerBatchRequest(command, inputUrl, outputUrls),
    },
  });
});

localTransforms.post("/:jobId/items/:itemId/result", async (context) => {
  const user = context.var.principal.user;
  const { jobId, itemId } = context.req.param();
  const parsed = LocalTransformResultRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const command = await findCommand(context.env, user, jobId, itemId);
  if (command instanceof Response) {
    return command;
  }
  const result = parsed.data.result as unknown as ContainerResult;
  let completed;
  try {
    const artifacts = mapContainerResult(command, result);
    const objectSizes = new Map(
      await Promise.all(
        command.artifacts.map(async (artifact) => {
          const object = await context.env.MEDIA.head(artifact.destinationObjectKey);
          return [artifact.artifactId, object?.size ?? null] as const;
        }),
      ),
    );
    verifyContainerObjects(command, result, objectSizes);
    completed = TransformResultSchema.parse({
      schemaVersion: 1,
      idempotencyKey: command.idempotencyKey,
      jobId: command.jobId,
      itemId: command.itemId,
      sourceMetadata: mapContainerSourceMetadata(result),
      artifacts,
    });
  } catch (error) {
    return context.json(
      { error: error instanceof Error ? error.message : "invalid transform result" },
      422,
    );
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const response = await library.fetch(
    `https://library.internal/internal/jobs/${encodeURIComponent(jobId)}/complete`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        itemId,
        owner: parsed.data.owner,
        fence: parsed.data.fence,
        result: completed,
      }),
    },
  );
  if (!response.ok) {
    return context.json({ error: await response.text() }, response.status === 409 ? 409 : 503);
  }
  console.info(
    structuredLog("info", "local_transform.completed", {
      userId: user.id,
      jobId,
      itemId,
      artifactCount: completed.artifacts.length,
    }),
  );
  return context.json({ ok: true, data: {} });
});

localTransforms.post("/:jobId/items/:itemId/fail", async (context) => {
  const user = context.var.principal.user;
  const { jobId, itemId } = context.req.param();
  const parsed = LocalTransformFailureRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: parsed.error.flatten() }, 400);
  }
  const command = await findCommand(context.env, user, jobId, itemId);
  if (command instanceof Response) {
    return command;
  }
  const library = context.env.LIBRARIES.getByName(user.durableObjectName);
  const response = await library.fetch(
    `https://library.internal/internal/jobs/${encodeURIComponent(jobId)}/fail`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        itemId,
        owner: parsed.data.owner,
        fence: parsed.data.fence,
        retryable: false,
        error: { code: "local_transform_failed", message: parsed.data.message, retryable: false },
      }),
    },
  );
  if (!response.ok) {
    return context.json({ error: await response.text() }, response.status === 409 ? 409 : 503);
  }
  return context.json({ ok: true, data: {} });
});
