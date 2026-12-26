import { TransformQueueMessageSchema } from "@streamist/core/ingest";

import type { Env, TransformQueueMessage } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { mediaTransformReadiness } from "../ops/readiness.ts";

/** Starts a transform workflow per queued cloud command once media transforms are ready. */
export async function dispatchTransforms(
  batch: MessageBatch<TransformQueueMessage>,
  env: Env,
): Promise<void> {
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
    const id = message.body.dispatchToken;
    // Older pending commands are adopted by the library on migration. A delayed delivery
    // must never create a second Workflow after the reservation has been replaced.
    if (!id || (message.body.dispatchExpiresAt ?? 0) <= Date.now()) {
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
        // One Workflow per reservation. Recovery allocates a fresh ID.
        id,
        params: parsed.data,
        retention: {
          successRetention: "7 days",
          errorRetention: "30 days",
        },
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
      // Creation may have succeeded before the producer lost its response.
      const existing = await env.TRANSFORM_WORKFLOW.get(id)
        .then((instance) => instance.status())
        .catch(() => null);
      if (existing && existing.status !== "unknown") {
        message.ack();
        continue;
      }
      console.error(
        structuredLog("error", "queue.dispatch_failed", {
          ...diagnosticError(error),
          jobId: parsed.data.jobId,
          itemId: parsed.data.itemId,
        }),
      );
      message.retry({
        delaySeconds: 60,
      });
    }
  }
}
