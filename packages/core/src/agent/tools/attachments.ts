import { z } from "zod";

import { CompleteUploadResponseSchema, CreateUploadApiResponseSchema } from "../../api/api.ts";
import { CreateUploadRequestSchema } from "../../ingest/media.ts";
import { LIMITS } from "../../limits.ts";
import {
  AttachmentMoveCommandSchema,
  AttachmentUpdateCommandSchema,
} from "../../management/management.ts";
import {
  AlbumIdSchema,
  AttachmentIdSchema,
  SourceFileIdSchema,
  SourceIdSchema,
} from "../../primitives.ts";
import { FILENAME_MAX_LENGTH } from "../../text/text.ts";
import { data, err, ok, type AgentClient } from "../client.ts";
import { IN_THE_TRASH, baseRevisionInput, commandFields, tool, type HandlersOf } from "../tool.ts";
import { completion, multipartCompletion, sha256Input, uploadSteps } from "../uploads.ts";

/** Listing them is `get_collection` and `query_library`; downloading them is `get_media_links`. */
export const attachmentTools = {
  prepare_attachment_upload: tool({
    scopes: ["library:read", "uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Stage a file to keep with an existing album as it is, such as a rip log, notes or a booklet in PDF. Scans that are images go to prepare_image_upload instead, and the files of a new import to prepare_import_upload. PUT it as prepare_import_upload says, then call finish_attachment_upload. Keep the URLs private.",
    input: {
      albumId: AlbumIdSchema,
      filename: z
        .string()
        .trim()
        .min(1)
        .max(FILENAME_MAX_LENGTH)
        .describe("The file's name with its extension, which it is shown and downloaded under."),
      byteSize: z.int().positive().max(LIMITS.attachmentBytes),
      sha256: sha256Input,
    },
  }),
  finish_attachment_upload: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "After PUT, verify the file and attach it to its album. It is there at once: nothing is converted, so there is no job or commit.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileId: SourceFileIdSchema,
      ...multipartCompletion,
      sha256: sha256Input,
    },
  }),
  update_attachment: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Rename an attachment of an album. Keep the extension: downloads use the name.",
    input: {
      attachmentId: AttachmentIdSchema,
      baseRevision: baseRevisionInput,
      patch: AttachmentUpdateCommandSchema.shape.patch,
    },
  }),
  move_attachment: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Move an attachment to another album.",
    input: {
      ...commandFields(AttachmentMoveCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  delete_attachment: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete an attachment and its file. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      attachmentId: AttachmentIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function attachmentHandlers(client: AgentClient): HandlersOf<typeof attachmentTools> {
  const { request, snapshot, apply } = client;
  const { staged } = uploadSteps(client);

  return {
    async prepare_attachment_upload({ albumId, ...file }) {
      const { entities, revision } = await snapshot();
      if (!entities.some((e) => e.entityType === "album" && e.id === albumId)) {
        return err({
          missing: true,
          revision,
        });
      }
      const body = CreateUploadRequestSchema.safeParse({
        ...file,
        attachmentAlbumId: albumId,
      });
      if (!body.success) {
        return err({
          outcome: "invalid_file",
          message: body.error.issues.map(({ message }) => message).join("; "),
        });
      }
      return staged(
        data(CreateUploadApiResponseSchema.parse(await request("/uploads", body.data))),
        body.data.byteSize,
      );
    },

    async finish_attachment_upload({ sourceId, sourceFileId, sha256, ...multipart }) {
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

    async update_attachment({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "attachment.update",
      });
    },

    async move_attachment({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "attachment.move",
      });
    },

    async delete_attachment({ baseRevision, attachmentId }) {
      return apply(baseRevision, {
        type: "attachment.delete",
        attachmentId,
      });
    },
  };
}
