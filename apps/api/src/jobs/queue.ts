import { TransformQueueMessageSchema } from "@streamist/core";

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
}
