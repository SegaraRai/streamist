import {
  TransformCommandSchema,
  TransformResultSchema,
  type TransformCommand,
  type TransformResult,
  plannedArtifacts,
} from "@streamist/core/ingest";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";

import { libraryName } from "../auth/accounts.ts";
import type { Env } from "../env.ts";
import { signR2Object } from "../media/storage.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";
import { mediaTransformReadiness } from "../ops/readiness.ts";
import { CLOUD_LEASE } from "./job-lease.ts";
import { persistResult } from "./persist-result.ts";
import { postTranscoderJob, transcoderWaitSeconds } from "./transcoder.ts";
import {
  producedArtifacts,
  mapContainerResult,
  mapContainerPictures,
  mapContainerSource,
  mapContainerSourceMetadata,
  toContainerBatchRequest,
  verifyContainerObjects,
  type ContainerResult,
} from "./transform-contract.ts";

/** Signed R2 URL TTL (seconds) for transcoder source reads and output writes. */
const TRANSFORM_URL_SECONDS = 60 * 60;

/** Maximum slot-polling attempts before failing when no Container becomes available. */
const MAX_TRANSFORM_ATTEMPTS = 1_440;

export class TransformWorkflow extends WorkflowEntrypoint<Env, TransformCommand> {
  override async run(
    event: Readonly<WorkflowEvent<TransformCommand>>,
    step: WorkflowStep,
  ): Promise<TransformResult | null> {
    // Workflow instances can outlive a deploy, so normalize older compatible
    // command payloads before the current implementation consumes them.
    let command = TransformCommandSchema.parse(event.payload);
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
    for (let attempt = 0; attempt < 5; attempt += 1) {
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
      throw new Error("media transform unavailable during dispatch reservation");
    }
    const claim = await step.do("claim job item", async () => {
      const response = await library.claimJobItem(command.jobId, {
        itemId: command.itemId,
        owner,
        leaseMillis: CLOUD_LEASE,
        dispatchToken: event.instanceId,
      });
      if (!response.ok) {
        throw new NonRetryableError(`claim failed with ${response.status}: ${response.message}`);
      }
      return response.data;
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

    let saving = false;
    try {
      const runTransform = async (prefix: string, activeCommand: TransformCommand) => {
        const transform = (attempt: number) =>
          step.do(
            `${prefix} ${String(attempt)}`,
            {
              retries: {
                limit: 3,
                delay: "10 seconds",
                backoff: "exponential",
              },
              timeout: "20 minutes",
            },
            async () => {
              const slot = await this.env.LIBRARIES.getByName(name)
                .takeSlot(command.itemId, owner, claim.fence)
                .catch((error: unknown) => {
                  if (
                    error &&
                    typeof error === "object" &&
                    "overloaded" in error &&
                    error.overloaded
                  ) {
                    return null;
                  }
                  throw error;
                });
              if (slot === null) {
                return null;
              }
              if (slot < 0) {
                throw new NonRetryableError("Cloud lease lost");
              }
              // Sign inside the retryable step so credentials are neither persisted as
              // Workflow step output nor reused after they expire.
              const inputUrl = await signR2Object(this.env, activeCommand.sourceObjectKey, "GET", {
                expiresSeconds: TRANSFORM_URL_SECONDS,
              });
              const outputUrls = new Map(
                await Promise.all(
                  plannedArtifacts(activeCommand).map(
                    async (artifact) =>
                      [
                        artifact.artifactId,
                        await signR2Object(this.env, artifact.destinationObjectKey, "PUT", {
                          expiresSeconds: TRANSFORM_URL_SECONDS,
                        }),
                      ] as const,
                  ),
                ),
              );
              const containerRequest = toContainerBatchRequest(activeCommand, inputUrl, outputUrls);
              const response = await postTranscoderJob(
                this.env,
                activeCommand.userId,
                slot,
                JSON.stringify(containerRequest),
              );
              if (!response) {
                return null;
              }
              if (!response.ok) {
                throw new Error(`transcoder returned ${response.status}: ${await response.text()}`);
              }
              return response.json<ContainerResult>();
            },
          );
        // Waiting for a free Container is not a failure and does not consume retries, since large
        // imports enqueue more concurrent files than available Containers.
        let outcome = await transform(1);
        for (let attempt = 2; !outcome && attempt <= MAX_TRANSFORM_ATTEMPTS; attempt += 1) {
          await step.sleep(
            `wait for ${prefix} ${String(attempt)}`,
            await step.do(
              "delay " + prefix + " " + String(attempt),
              async () => transcoderWaitSeconds(attempt - 1) * 1_000,
            ),
          );
          outcome = await transform(attempt);
        }
        if (!outcome) {
          throw new Error("the transcoders remained busy");
        }
        await step.do("release " + prefix, async () => {
          // Completion or recovery also frees the slot. A lost release must not discard the output.
          await this.env.LIBRARIES.getByName(name)
            .releaseSlot(command.itemId, owner, claim.fence)
            .catch((error: unknown) => {
              console.warn(
                structuredLog("warn", "workflow.release_failed", {
                  itemId: command.itemId,
                  ...diagnosticError(error),
                }),
              );
            });
        });
        return outcome;
      };

      let result = await runTransform("transform source", command);
      if (result.status === "cue_detected") {
        if (!result.embedded_cue) {
          throw new Error("Transcoder reported cue_detected without embedded_cue");
        }
        const cueOutcome = await step.do("handle embedded cue", async () => {
          const response = await library.handleEmbeddedCue(command.jobId, {
            itemId: command.itemId,
            owner,
            fence: claim.fence,
            embeddedCueBase64: result.embedded_cue!,
            audioDurationMs: result.audio_duration_ms ?? null,
            sourceMetadata: mapContainerSourceMetadata(result),
          });
          if (!response.ok) {
            throw new Error(
              `embedded cue handling failed with ${response.status}: ${response.message}`,
            );
          }
          return response.data;
        });
        if (cueOutcome.outcome !== "replanned") {
          console.info(
            structuredLog("info", "workflow.embedded_cue_paused", {
              workflowInstanceId: event.instanceId,
              jobId: command.jobId,
              itemId: command.itemId,
              outcome: cueOutcome.outcome,
            }),
          );
          return null;
        }
        command = TransformCommandSchema.parse(cueOutcome.command);
        result = await runTransform("transform embedded cue", command);
      }
      const artifacts = mapContainerResult(command, result);
      await step.do("verify transformed objects", async () => {
        const objectSizes = new Map(
          await Promise.all(
            producedArtifacts(command, result).map(async (artifact) => {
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
        rawSourceTags: result.source_metadata?.raw_tags,
        source: mapContainerSource(result),
        ...mapContainerPictures(result),
        artifacts,
      });
      saving = true;
      await persistResult(step, () =>
        this.env.LIBRARIES.getByName(name).completeJobItem(command.jobId, {
          itemId: command.itemId,
          owner,
          fence: claim.fence,
          result: completed,
        }),
      );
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
      if (saving) {
        throw error;
      }
      await step.do(
        "persist failure",
        {
          retries: {
            limit: 0,
            delay: "1 second",
          },
        },
        async () => {
          const response = await this.env.LIBRARIES.getByName(name).failJobItem(command.jobId, {
            itemId: command.itemId,
            owner,
            fence: claim.fence,
            retryable: false,
            error: {
              code: "transform_failed",
              message: diagnostic.errorMessage,
              retryable: false,
            },
          });
          if (!response.ok) {
            throw new NonRetryableError(response.message);
          }
        },
      );
      throw error;
    }
  }
}
