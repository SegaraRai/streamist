import { z } from "zod";

import { SignUploadPartsResponseSchema } from "../api/api.ts";
import { planUploadParts, type CreateUploadResponse } from "../ingest/media.ts";
import { LIMITS } from "../limits.ts";
import { Sha256Schema } from "../primitives.ts";
import { data, ok, type AgentClient } from "./client.ts";

export const sha256Input = Sha256Schema.optional().describe(
  "Optional: the server measures the file itself, and checks it against this when given.",
);

/** What finishing a file staged in parts takes: the parts sent and the ETag each PUT answered. */
export const multipartCompletion = {
  uploadId: z.string().min(1).optional().describe("uploadId from the prepare answer, for parts."),
  parts: z
    .array(
      z.object({
        partNumber: z.int().min(1).max(LIMITS.uploadParts),
        etag: z.string().min(1).describe("The ETag header the part's PUT answered."),
      }),
    )
    .max(LIMITS.uploadParts)
    .optional()
    .describe("Every part sent, for a file staged in parts."),
};

/** What staging a file takes, for music and images alike. */
export function uploadSteps({ request }: AgentClient) {
  /** Signs a PUT URL for each part of a multipart upload, or for the parts named. */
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

  /** What a prepare tool answers: the upload, with every part's URL when it goes in parts. */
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

/** The request that finishes an upload, with the parts of a multipart one. */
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
