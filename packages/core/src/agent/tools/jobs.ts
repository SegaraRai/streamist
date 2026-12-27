import { z } from "zod";

import { GetJobResponseSchema, ListJobsResponseSchema } from "../../api/api.ts";
import { EmbeddedCueResolutionSchema } from "../../ingest/media.ts";
import { JobIdSchema, JobItemIdSchema } from "../../primitives.ts";
import { data, notFound, ok, type AgentClient } from "../client.ts";
import { pageLimit, tool, type HandlersOf } from "../tool.ts";

const cursorInput = z.string().optional().describe("nextCursor from the previous page.");

export const jobTools = {
  list_jobs: tool({
    scopes: ["library:read"],
    effect: "read",
    description: "Recent library jobs, newest first. Follow nextCursor for older imports.",
    input: {
      cursor: cursorInput,
      limit: pageLimit,
    },
  }),
  get_job: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Get processing status, files and current track IDs for a job. Track revisions are not library revisions.",
    input: {
      jobId: JobIdSchema,
    },
  }),
  retry_job: tool({
    scopes: ["library:write"],
    effect: "additive",
    description:
      "Retry failed items in a failed or partially failed job, or resolve a pending embedded CUE sheet on a job item. Local-transcoding jobs remain assigned to their local client; use transcode_job_in_cloud to switch them to server-side transcoding.",
    input: {
      jobId: JobIdSchema,
      itemId: JobItemIdSchema.optional().describe(
        "Job item ID whose embedded CUE sheet is being resolved by embeddedCue.",
      ),
      embeddedCue: EmbeddedCueResolutionSchema.optional().describe(
        "Specify a text encoding to decode the embedded CUE sheet, or ignore it to import the file as a single track.",
      ),
    },
  }),
  transcode_job_in_cloud: tool({
    scopes: ["library:write"],
    effect: "additive",
    description:
      'Switch a pending local-transcoding job (`executor: "local"`) to server-side transcoding for its remaining items, e.g., when the original importing machine is unavailable.',
    input: {
      jobId: JobIdSchema,
    },
  }),
  remove_job: tool({
    scopes: ["library:write"],
    effect: "destructive",
    description:
      'Remove a finished job or a pending local-transcoding job (`executor: "local"`) from import history. Already-imported items are kept; unimported staged files are deleted.',
    input: {
      jobId: JobIdSchema,
    },
  }),
} as const;

export function jobHandlers(client: AgentClient): HandlersOf<typeof jobTools> {
  const { request, change } = client;

  return {
    async list_jobs({ cursor, limit }) {
      const params = new URLSearchParams({
        limit: String(limit ?? 30),
      });
      if (cursor) {
        params.set("cursor", cursor);
      }
      return ok(data(ListJobsResponseSchema.parse(await request("/library/jobs?" + params))));
    },

    async get_job({ jobId }) {
      return ok(data(GetJobResponseSchema.parse(await request("/library/jobs/" + jobId))));
    },

    async retry_job({ jobId, itemId, embeddedCue }) {
      const body =
        itemId || embeddedCue
          ? {
              ...(itemId ? { itemId } : {}),
              ...(embeddedCue ? { embeddedCue } : {}),
            }
          : undefined;
      const answer = await change("/library/jobs/" + jobId + "/retry", "POST", body);
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "queued",
      });
    },

    async transcode_job_in_cloud({ jobId }) {
      const answer = await change("/library/jobs/" + jobId + "/cloud", "POST");
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "queued",
      });
    },

    async remove_job({ jobId }) {
      const answer = await change("/library/jobs/" + jobId, "DELETE");
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "removed",
      });
    },
  };
}
