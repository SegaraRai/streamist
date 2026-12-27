import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { Job } from "@streamist/client";

import type { FileUpload } from "./file-uploads.svelte.ts";
import { uploadProgressMessage } from "./upload.ts";

/** Maps an upload, job, or job-file status string to its localized display label. */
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

/** Returns the localized status label for an item file upload, including percentage when known. */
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

/** Returns the localized status label for an import job, distinguishing locally-converted jobs. */
export function jobStatusLabel(job: Job): MessageDescriptor {
  if (job.convertsLocally && job.status === "queued") {
    return msg`Waiting for its computer`;
  }
  if (job.convertsLocally && job.status === "running") {
    return msg`Converting on a computer`;
  }
  return uploadStatusLabel(job.status);
}

/** Returns true if a job is still `"queued"` or `"running"`. */
export function isUnfinished(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}
