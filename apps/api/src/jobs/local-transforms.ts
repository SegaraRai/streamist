import {
  LocalTransformFailureRequestSchema,
  LocalTransformResultRequestSchema,
} from "@streamist/core/api";
import {
  TransformResultSchema,
  plannedArtifacts,
  type TransformCommand,
} from "@streamist/core/ingest";
import { JobIdSchema, JobItemIdSchema } from "@streamist/core/primitives";
import { Hono } from "hono";
import { z } from "zod";

import {
  authenticate,
  defineAppHandler,
  orNotFound,
  requireScope,
  type AppEnv,
} from "../auth/principal.ts";
import type { Env, SessionUser } from "../env.ts";
import { createR2Signer } from "../media/storage.ts";
import { structuredLog } from "../ops/observability.ts";
import { LOCAL_UPLOAD_URL_SECONDS as SIGNED_URL_SECONDS } from "./job-lease.ts";
import {
  mapContainerPictures,
  mapContainerResult,
  mapContainerSource,
  mapContainerSourceMetadata,
  producedArtifacts,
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

async function localCommands(env: Env, user: SessionUser, jobId: string) {
  const library = env.LIBRARIES.getByName(user.durableObjectName);
  const {
    data: { items },
  } = await library.jobItems(jobId);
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

const jobParam = orNotFound(
  z.object({
    jobId: JobIdSchema,
  }),
);

const jobItemParam = orNotFound(
  z.object({
    jobId: JobIdSchema,
    itemId: JobItemIdSchema,
  }),
);

localTransforms.get(
  "/:jobId",
  defineAppHandler({ param: jobParam })(async (context, { param }) => {
    const items = await localCommands(context.env, context.var.principal.user, param.jobId);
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
  }),
);

localTransforms.post(
  "/:jobId/items/:itemId/claim",
  defineAppHandler({ param: jobItemParam })(async (context, { param }) => {
    const user = context.var.principal.user;
    const { jobId, itemId } = param;
    const command = await findCommand(context.env, user, jobId, itemId);
    if (command instanceof Response) {
      return command;
    }
    const owner = `local:${crypto.randomUUID()}`;
    const library = context.env.LIBRARIES.getByName(user.durableObjectName);
    const claimed = await library.claimJobItem(jobId, {
      itemId,
      owner,
      leaseMillis: LEASE_MILLIS,
    });
    if (!claimed.ok) {
      return context.json({ error: "claim failed" }, 503);
    }
    const claim = claimed.data;
    if (!claim.claimed) {
      return context.json({ error: "job item is already claimed or finished" }, 409);
    }
    const sign = createR2Signer(context.env);
    const outputUrls = new Map(
      await Promise.all(
        plannedArtifacts(command).map(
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
  }),
);

localTransforms.post(
  "/:jobId/items/:itemId/result",
  defineAppHandler({
    param: jobItemParam,
    json: LocalTransformResultRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { jobId, itemId } = param;
    const command = await findCommand(context.env, user, jobId, itemId);
    if (command instanceof Response) {
      return command;
    }
    const result = json.result as unknown as ContainerResult;
    if (result.status === "cue_detected") {
      if (
        result.job_id !== `${command.jobId}:${command.itemId}` ||
        typeof result.embedded_cue !== "string" ||
        !result.embedded_cue.length
      ) {
        return context.json({ error: "invalid embedded CUE result" }, 422);
      }
      const library = context.env.LIBRARIES.getByName(user.durableObjectName);
      const response = await library.handleEmbeddedCue(jobId, {
        itemId,
        owner: json.owner,
        fence: json.fence,
        embeddedCueBase64: result.embedded_cue,
        audioDurationMs: result.audio_duration_ms ?? null,
        sourceMetadata: mapContainerSourceMetadata(result),
      });
      if (!response.ok) {
        return context.json({ error: response.message }, response.status === 409 ? 409 : 503);
      }
      return context.json({
        ok: true,
        data: {
          outcome: response.data.outcome,
        },
      });
    }
    let completed;
    try {
      const artifacts = mapContainerResult(command, result);
      const objectSizes = new Map(
        await Promise.all(
          producedArtifacts(command, result).map(async (artifact) => {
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
        rawSourceTags: result.source_metadata?.raw_tags,
        source: mapContainerSource(result),
        ...mapContainerPictures(result),
        artifacts,
      });
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : "invalid transform result" },
        422,
      );
    }
    const library = context.env.LIBRARIES.getByName(user.durableObjectName);
    const response = await library.completeJobItem(jobId, {
      itemId,
      owner: json.owner,
      fence: json.fence,
      result: completed,
    });
    if (!response.ok) {
      return context.json({ error: response.message }, response.status === 409 ? 409 : 503);
    }
    console.info(
      structuredLog("info", "local_transform.completed", {
        userId: user.id,
        jobId,
        itemId,
        artifactCount: completed.artifacts.length,
      }),
    );
    return context.json({
      ok: true,
      data: { outcome: "completed" },
    });
  }),
);

localTransforms.post(
  "/:jobId/items/:itemId/fail",
  defineAppHandler({
    param: jobItemParam,
    json: LocalTransformFailureRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const { jobId, itemId } = param;
    const command = await findCommand(context.env, user, jobId, itemId);
    if (command instanceof Response) {
      return command;
    }
    const library = context.env.LIBRARIES.getByName(user.durableObjectName);
    const response = await library.failJobItem(jobId, {
      itemId,
      owner: json.owner,
      fence: json.fence,
      retryable: false,
      error: { code: "local_transform_failed", message: json.message, retryable: false },
    });
    if (!response.ok) {
      return context.json({ error: response.message }, response.status === 409 ? 409 : 503);
    }
    return context.json({
      ok: true,
      data: {},
    });
  }),
);
