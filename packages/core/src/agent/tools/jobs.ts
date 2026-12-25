import { z } from "zod";

import { GetJobResponseSchema, ListJobsResponseSchema } from "../../api.ts";
import { EmbeddedCueResolutionSchema } from "../../ingest/media.ts";
import { JobIdSchema, JobItemIdSchema } from "../../primitives.ts";
import { data, err, ok, type AgentClient } from "../client.ts";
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
      "Try the files of a failed or partly failed job again, or resolve an embedded CUE sheet of one of its files. A job for local transcoding waits for its computer again; transcode_job_in_cloud hands it to the server instead.",
    input: {
      jobId: JobIdSchema,
      itemId: JobItemIdSchema.optional().describe(
        "The file of the job whose embedded CUE sheet embeddedCue resolves.",
      ),
      embeddedCue: EmbeddedCueResolutionSchema.optional().describe(
        "Read the embedded CUE sheet in a text encoding, or ignore it and import the file as one track.",
      ),
    },
  }),
  transcode_job_in_cloud: tool({
    scopes: ["library:write"],
    effect: "additive",
    description:
      "Let the server transcode what remains of a job that waits for local transcoding (executor local), for example when the computer that imported it is gone.",
    input: {
      jobId: JobIdSchema,
    },
  }),
  remove_job: tool({
    scopes: ["library:write"],
    effect: "destructive",
    description:
      "Remove a job from the import history that is finished, or that waits for local transcoding (executor local). What it imported stays; the files it did not import are deleted.",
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
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "queued",
      });
    },

    async transcode_job_in_cloud({ jobId }) {
      const answer = await change("/library/jobs/" + jobId + "/cloud", "POST");
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "queued",
      });
    },

    async remove_job({ jobId }) {
      const answer = await change("/library/jobs/" + jobId, "DELETE");
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "removed",
      });
    },
  };
}
