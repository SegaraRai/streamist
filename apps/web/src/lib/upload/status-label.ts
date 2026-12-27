import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Job } from "@streamist/client";

import type { FileUpload } from "./file-uploads.svelte.ts";
import { uploadProgressMessage } from "./upload.ts";

/** What an upload, a job or one of its files is doing, as the import screen says it. */
export function uploadStatusLabel(status: string): MessageDescriptor {
  switch (status) {
    case "queued":
      return msg`Queued`;
    case "hashing":
      return msg`Checking file`;
    case "uploading":
      return msg`Uploading`;
    case "completing":
      return msg`Finalizing`;
    case "paused":
      return msg`Paused`;
    case "pending":
      return msg`Waiting`;
    case "running":
      return msg`Processing`;
    case "completed":
    case "succeeded":
      return msg`Completed`;
    case "partially_succeeded":
      return msg`Partly completed`;
    case "skipped":
      return msg`Skipped`;
    case "cancelled":
      return msg`Cancelled`;
    case "failed":
    default:
      return msg`Failed`;
  }
}

/** What a file being added to an item is doing, with how far it is where that is known. */
export function fileUploadLabel({
  status,
  progress,
}: Pick<FileUpload, "status" | "progress">): MessageDescriptor {
  return status === "hashing" || status === "uploading"
    ? uploadProgressMessage({
        phase: status,
        loaded: progress,
        total: 1,
      })
    : uploadStatusLabel(status === "processing" ? "running" : status);
}

/** What a job waits for, where that is not the server. */
export function jobStatusLabel(job: Job): MessageDescriptor {
  if (job.convertsLocally && job.status === "queued") {
    return msg`Waiting for its computer`;
  }
  if (job.convertsLocally && job.status === "running") {
    return msg`Converting on a computer`;
  }
  return uploadStatusLabel(job.status);
}

/** Whether a job still runs, or waits to. */
export function isUnfinished(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}
