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
      "Stage one file of a music import. Upload the best source at hand as it is, with its tags and embedded artwork: Streamist keeps the original, reads its tags, makes its own streaming copies and splits a disc image by its CUE sheet, and takes FLAC, ALAC, WAV, AIFF, APE, TAK, TTA, WavPack and lossy formats. Never convert, re-encode, split or shrink anything first. Stage every file of one release under one sourceId, in any order: audio, CUE sheets, artwork, lyrics as .lrc files named like their audio file, and rip logs (EAC, XLD), notes or PDF booklets of at most 200 MiB. The album keeps the lyrics files, logs, notes and booklets as attachments. PUT the raw file to uploadUrl, or each part to its parts[].uploadUrl keeping each response's ETag, without Authorization; mode existing needs no PUT. Then call finish_import_upload. URLs last about 15 minutes (renew_upload_urls) and must stay private.",
    input: {
      sourceId: SourceIdSchema.optional().describe(
        "Omit for the first file of an import; pass the sourceId its answer gave for the rest.",
      ),
      filename: z
        .string()
        .trim()
        .min(1)
        .max(FILENAME_MAX_LENGTH)
        .describe("The file's name with its extension, which tells its kind."),
      byteSize: z.int().positive().max(LIMITS.uploadBytes),
      textEncoding: CueTextEncodingSchema.optional().describe(
        "The encoding a CUE sheet is read in; detected from its bytes when omitted.",
      ),
      sha256: sha256Input,
    },
  }),
  renew_upload_urls: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Sign fresh PUT URLs for a staged file whose URLs expired before it was sent: its uploadUrl, or the URLs of its parts.",
    input: {
      sourceFileId: SourceFileIdSchema,
      partNumbers: z
        .array(z.int().min(1).max(LIMITS.uploadParts))
        .min(1)
        .max(LIMITS.partsPerRequest)
        .optional()
        .describe("The parts still to send; omit for every part."),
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
      "Import the finished files of one sourceId together, as a new album or into an existing one; the server matches audio to its CUE sheet's FILE lines by name and transcodes it. Poll get_job.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileIds: z.array(SourceFileIdSchema).min(1).max(LIMITS.filesPerImport),
      targetAlbumId: AlbumIdSchema.optional().describe(
        "Add the tracks to this existing album instead of making one from the files' tags.",
      ),
      discNumber: z
        .int()
        .positive()
        .max(LIMITS.trackNumber)
        .optional()
        .describe("The disc of targetAlbumId the tracks go on."),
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
        // A pending upload does not say its part size, which is the same for every upload.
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
