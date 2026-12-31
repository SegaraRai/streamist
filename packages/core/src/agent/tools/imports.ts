import { z } from "zod";

import {
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateUploadApiResponseSchema,
  GetPendingUploadResponseSchema,
} from "../../api/api.ts";
import { CueTextEncodingSchema } from "../../cue/cue-encoding.ts";
import { CreateUploadRequestSchema, UPLOAD_PART_BYTES } from "../../ingest/media.ts";
import { LIMITS } from "../../limits.ts";
import { AlbumIdSchema, SourceFileIdSchema, SourceIdSchema } from "../../primitives.ts";
import { FILENAME_MAX_LENGTH } from "../../text/text.ts";
import { data, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";
import { completion, multipartCompletion, sha256Input, uploadSteps } from "../uploads.ts";

export const importTools = {
  prepare_import_upload: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Stage one file for a music import. Upload the highest-quality source file unchanged with its tags and embedded artwork; Streamist archives the original, reads tags, generates streaming variants, splits disc images by CUE sheet, and accepts FLAC, ALAC, WAV, AIFF, APE, TAK, TTA, WavPack, and lossy formats. Do not transcode, split, or compress files beforehand. Each sourceId creates a single album regardless of file tags, so use a separate sourceId for each release. Stage all files for one release under the same sourceId in any order: audio, CUE sheets, artwork, .lrc lyrics (matching the audio basename), and rip logs (EAC, XLD), notes, or PDF booklets (max 200 MiB, stored as album attachments). Upload raw bytes via PUT to uploadUrl (or each part to parts[].uploadUrl, recording each response ETag) without Authorization; skip PUT if mode is existing. Then call finish_import_upload. URLs expire after ~15 minutes (use renew_upload_urls) and must be kept private.",
    input: {
      sourceId: SourceIdSchema.optional().describe(
        "Omit for the first file of an import; reuse the returned sourceId for remaining files in the same release.",
      ),
      filename: z
        .string()
        .trim()
        .min(1)
        .max(FILENAME_MAX_LENGTH)
        .describe("Filename with extension (used to determine file type)."),
      byteSize: z.int().positive().max(LIMITS.uploadBytes),
      textEncoding: CueTextEncodingSchema.optional().describe(
        "Text encoding for decoding a CUE sheet; auto-detected if omitted.",
      ),
      sha256: sha256Input,
    },
  }),
  renew_upload_urls: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Generate fresh presigned PUT URLs (single uploadUrl or multipart part URLs) for a staged file whose previous URLs expired.",
    input: {
      sourceFileId: SourceFileIdSchema,
      partNumbers: z
        .array(z.int().min(1).max(LIMITS.uploadParts))
        .min(1)
        .max(LIMITS.partsPerRequest)
        .optional()
        .describe("Part numbers still needing upload; omit to sign all parts."),
    },
  }),
  finish_import_upload: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "After PUT, verify one file of a music import. Once every file is finished, call commit_import.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileId: SourceFileIdSchema,
      ...multipartCompletion,
      sha256: sha256Input,
    },
  }),
  commit_import: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Commit all finished files under a sourceId as a new album or into an existing album. The server matches audio files to CUE sheet FILE entries by filename and queues transcoding. Poll get_job for progress.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileIds: z.array(SourceFileIdSchema).min(1).max(LIMITS.filesPerImport),
      targetAlbumId: AlbumIdSchema.optional().describe(
        "Existing album ID to append tracks to, instead of creating a new album from file tags.",
      ),
      discNumber: z
        .int()
        .positive()
        .max(LIMITS.trackNumber)
        .optional()
        .describe("Target disc number within targetAlbumId."),
    },
  }),
} as const;

export function importHandlers(client: AgentClient): HandlersOf<typeof importTools> {
  const { request } = client;

  const { signParts, staged } = uploadSteps(client);

  return {
    async prepare_import_upload(file) {
      const body = CreateUploadRequestSchema.parse(file);
      return staged(
        data(CreateUploadApiResponseSchema.parse(await request("/uploads", body))),
        body.byteSize,
      );
    },

    async renew_upload_urls({ sourceFileId, partNumbers }) {
      const pending = data(
        GetPendingUploadResponseSchema.parse(await request("/uploads/" + sourceFileId)),
      );
      if (pending.mode === "single" || !pending.uploadId) {
        return ok({
          mode: "single",
          uploadUrl: pending.uploadUrl,
          expiresAt: pending.expiresAt,
        });
      }
      return ok({
        mode: "multipart",
        uploadId: pending.uploadId,
        // Pending upload records omit partSize because it is always UPLOAD_PART_BYTES.
        parts: await signParts(
          sourceFileId,
          pending.uploadId,
          pending.byteSize,
          UPLOAD_PART_BYTES,
          partNumbers,
        ),
      });
    },

    async finish_import_upload({ sourceId, sourceFileId, sha256, ...multipart }) {
      return ok(
        data(
          CompleteUploadResponseSchema.parse(
            await request(
              "/uploads/" + sourceId + "/" + sourceFileId + "/complete",
              completion(sourceFileId, sha256, multipart),
            ),
          ),
        ),
      );
    },

    async commit_import({ sourceId, ...commit }) {
      return ok(
        data(
          CommitUploadSourceResponseSchema.parse(
            await request("/uploads/" + sourceId + "/commit", {
              ...commit,
              transcode: "cloud",
            }),
          ),
        ),
      );
    },
  };
}
