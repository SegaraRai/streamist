import { getContainer } from "@cloudflare/containers";
import {
  TransformCommandSchema,
  TransformResultSchema,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

import { libraryName } from "../auth/accounts.ts";
import type { Env } from "../env.ts";
import { signR2Object } from "../media/storage.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { mediaTransformReadiness } from "../ops/readiness.ts";
import {
  mapContainerResult,
  mapContainerSourceMetadata,
  toContainerBatchRequest,
  verifyContainerObjects,
  type ContainerResult,
} from "./transform-contract.ts";

export class TransformWorkflow extends WorkflowEntrypoint<Env, TransformCommand> {
  override async run(
    event: Readonly<WorkflowEvent<TransformCommand>>,
    step: WorkflowStep,
  ): Promise<TransformResult> {
    // Workflow instances can outlive a deploy, so normalize older compatible
    // command payloads before the current implementation consumes them.
    const command = TransformCommandSchema.parse(event.payload);
    const owner = `workflow:${event.instanceId}`;
    console.info(
      structuredLog("info", "workflow.started", {
        workflowInstanceId: event.instanceId,
        userId: command.userId,
        jobId: command.jobId,
        itemId: command.itemId,
        sourceFileId: command.sourceFileId,
      }),
    );
    const name = await step.do("resolve library", () =>
      libraryName(this.env.ACCOUNTS, command.userId),
    );
    if (!name) {
      throw new NonRetryableError(`account ${command.userId} no longer exists`);
    }
    const library = this.env.LIBRARIES.getByName(name);
    let mediaReady = false;
    for (let attempt = 0; attempt < 1_440; attempt += 1) {
      const readiness = await step.do(`check media readiness ${String(attempt + 1)}`, () =>
        mediaTransformReadiness(this.env),
      );
      if (readiness.available) {
        mediaReady = true;
        break;
      }
      await step.sleep(`wait for media readiness ${String(attempt + 1)}`, "1 minute");
    }
    if (!mediaReady) {
      throw new Error("media transform remained unavailable for 24 hours");
    }
    const claim = await step.do("claim job item", async () => {
      const response = await library.fetch(
        `https://library.internal/internal/jobs/${command.jobId}/claim`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            itemId: command.itemId,
            owner,
            leaseMillis: 21_600_000,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(`claim failed with ${response.status}`);
      }
      return response.json<{ claimed: boolean; fence: number }>();
    });
    if (!claim.claimed) {
      console.warn(
        structuredLog("warn", "workflow.claim_rejected", {
          workflowInstanceId: event.instanceId,
          jobId: command.jobId,
          itemId: command.itemId,
        }),
      );
      throw new Error("job item is already claimed or terminal");
    }

    console.info(
      structuredLog("info", "workflow.claimed", {
        workflowInstanceId: event.instanceId,
        jobId: command.jobId,
        itemId: command.itemId,
        fence: claim.fence,
      }),
    );

    try {
      const result = await step.do(
        "transform source",
        {
          retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
          timeout: "20 minutes",
        },
        async () => {
          // Sign inside the retryable step so credentials are neither persisted as
          // Workflow step output nor reused after they expire.
          const inputUrl = await signR2Object(this.env, command.sourceObjectKey, "GET", {
            expiresSeconds: 3_600,
          });
          const outputUrls = new Map(
            await Promise.all(
              command.artifacts.map(
                async (artifact) =>
                  [
                    artifact.artifactId,
                    await signR2Object(this.env, artifact.destinationObjectKey, "PUT", {
                      expiresSeconds: 3_600,
                    }),
                  ] as const,
              ),
            ),
          );
          const containerRequest = toContainerBatchRequest(command, inputUrl, outputUrls);
          const container = getContainer(this.env.Transcoder, command.userId);
          const response = await container.fetch("http://container/v1/jobs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(containerRequest),
          });
          if (!response.ok) {
            throw new Error(`transcoder returned ${response.status}: ${await response.text()}`);
          }
          return response.json<ContainerResult>();
        },
      );
      const artifacts = mapContainerResult(command, result);
      await step.do("verify transformed objects", async () => {
        const objectSizes = new Map(
          await Promise.all(
            command.artifacts.map(async (artifact) => {
              const object = await this.env.MEDIA.head(artifact.destinationObjectKey);
              return [artifact.artifactId, object?.size ?? null] as const;
            }),
          ),
        );
        verifyContainerObjects(command, result, objectSizes);
      });
      const completed = TransformResultSchema.parse({
        schemaVersion: 1,
        idempotencyKey: command.idempotencyKey,
        jobId: command.jobId,
        itemId: command.itemId,
        sourceMetadata: mapContainerSourceMetadata(result),
        artifacts,
      });
      await step.do("persist result", async () => {
        const response = await library.fetch(
          `https://library.internal/internal/jobs/${command.jobId}/complete`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              itemId: command.itemId,
              owner,
              fence: claim.fence,
              result: completed,
            }),
          },
        );
        if (!response.ok) {
          throw new Error(
            `persist result failed with ${response.status}: ${await response.text()}`,
          );
        }
      });
      console.info(
        structuredLog("info", "workflow.completed", {
          workflowInstanceId: event.instanceId,
          jobId: command.jobId,
          itemId: command.itemId,
          artifactCount: artifacts.length,
        }),
      );
      return completed;
    } catch (error) {
      const diagnostic = diagnosticError(error);
      console.error(
        structuredLog("error", "workflow.failed", {
          workflowInstanceId: event.instanceId,
          jobId: command.jobId,
          itemId: command.itemId,
          ...diagnostic,
        }),
      );
      await step.do("persist failure", async () => {
        await library.fetch(`https://library.internal/internal/jobs/${command.jobId}/fail`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            itemId: command.itemId,
            owner,
            fence: claim.fence,
            retryable: false,
            error: {
              code: "transform_failed",
              message: diagnostic.errorMessage,
              retryable: false,
            },
          }),
        });
      });
      throw error;
    }
  }
}
