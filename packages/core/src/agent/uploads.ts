import { z } from "zod";

import { SignUploadPartsResponseSchema } from "../api/api.ts";
import { planUploadParts, type CreateUploadResponse } from "../ingest/media.ts";
import { LIMITS } from "../limits.ts";
import { Sha256Schema } from "../primitives.ts";
import { data, ok, type AgentClient } from "./client.ts";

export const sha256Input = Sha256Schema.optional().describe(
  "Optional SHA-256 hex digest; when provided, the server verifies the uploaded file against it.",
);

/** Schema fields for completing a multipart upload (upload ID and uploaded part ETags). */
export const multipartCompletion = {
  uploadId: z
    .string()
    .min(1)
    .optional()
    .describe("Multipart uploadId returned by the prepare tool (required for multipart uploads)."),
  parts: z
    .array(
      z.object({
        partNumber: z.int().min(1).max(LIMITS.uploadParts),
        etag: z.string().min(1).describe("The ETag header the part's PUT answered."),
      }),
    )
    .max(LIMITS.uploadParts)
    .optional()
    .describe("All uploaded parts (required for multipart uploads)."),
};

/** Shared upload staging helpers for audio and image files. */
export function uploadSteps({ request }: AgentClient) {
  /** Signs PUT URLs for all parts of a multipart upload, or only the specified part numbers. */
  async function signParts(
    sourceFileId: string,
    uploadId: string,
    byteSize: number,
    partSize: number,
    partNumbers?: readonly number[],
  ) {
    const plan = planUploadParts(byteSize, partSize).filter(
      ({ partNumber }) => !partNumbers || partNumbers.includes(partNumber),
    );
    const signed = data(
      SignUploadPartsResponseSchema.parse(
        await request("/uploads/parts", {
          sourceFileId,
          uploadId,
          parts: plan.map(({ partNumber, byteSize: size }) => ({
            partNumber,
            byteSize: size,
          })),
        }),
      ),
    );
    const urls = new Map(signed.parts.map((part) => [part.partNumber, part.uploadUrl]));
    return plan.map((part) => ({
      ...part,
      uploadUrl: urls.get(part.partNumber),
    }));
  }

  /** Formats a prepare-upload response, signing part URLs when the upload uses multipart mode. */
  async function staged(created: CreateUploadResponse, byteSize: number) {
    if (created.mode !== "multipart") {
      return ok(created);
    }
    return ok({
      ...created,
      parts: await signParts(created.sourceFileId, created.uploadId, byteSize, created.partSize),
    });
  }

  return {
    signParts,
    staged,
  };
}

/** Builds the request payload to complete a single-part or multipart upload. */
export function completion(
  sourceFileId: string,
  sha256: string | undefined,
  multipart: {
    uploadId?: string | undefined;
    parts?:
      | {
          partNumber: number;
          etag: string;
        }[]
      | undefined;
  },
) {
  return {
    sourceFileId,
    sha256,
    ...(multipart.uploadId ? { uploadId: multipart.uploadId } : {}),
    parts: multipart.parts ?? [],
  };
}
