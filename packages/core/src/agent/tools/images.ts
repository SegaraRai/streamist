import { z } from "zod";

import {
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateUploadApiResponseSchema,
} from "../../api/api.ts";
import { CreateUploadRequestSchema } from "../../ingest/media.ts";
import { ImageOwnerSchema } from "../../library/entities.ts";
import { LIMITS } from "../../limits.ts";
import {
  ImageMoveCommandSchema,
  ImageRoleReplaceCommandSchema,
  ImageUpdateCommandSchema,
} from "../../management/management.ts";
import { ImageIdSchema, SourceFileIdSchema, SourceIdSchema } from "../../primitives.ts";
import { FILENAME_MAX_LENGTH, lineInput } from "../../text/text.ts";
import { data, err, ok, type AgentClient } from "../client.ts";
import {
  IN_THE_TRASH,
  asProfile,
  baseRevisionInput,
  commandFields,
  tool,
  type HandlersOf,
} from "../tool.ts";
import { completion, multipartCompletion, sha256Input, uploadSteps } from "../uploads.ts";

export const imageTools = {
  list_images: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "List images and their assigned roles for one album, artist or playlist. Use revision for set_image_role.",
    input: {
      owner: ImageOwnerSchema,
      ...asProfile,
    },
  }),
  prepare_image_upload: tool({
    scopes: ["library:read", "uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "Stage a new image, such as a cover or a booklet scan, without replacing current artwork. Upload the largest original as it is (JPEG, PNG, WebP, AVIF, JPEG XL, HEIC, TIFF and more): Streamist renders the sizes it shows. PUT it as prepare_import_upload says, then call finish_image_upload. Keep the URLs private.",
    input: {
      owner: ImageOwnerSchema,
      name: lineInput()
        .optional()
        .describe("The name list_images shows; the file name without its extension when omitted."),
      filename: z
        .string()
        .trim()
        .min(1)
        .max(FILENAME_MAX_LENGTH)
        .describe("The file's name with its extension, which tells its format."),
      byteSize: z.int().positive().max(LIMITS.uploadBytes),
      sha256: sha256Input,
    },
  }),
  finish_image_upload: tool({
    scopes: ["uploads"],
    effect: "additive",
    remoteOnly: true,
    description:
      "After PUT, verify the image and queue cloud conversion. Poll get_job, then list_images and set_image_role.",
    input: {
      sourceId: SourceIdSchema,
      sourceFileId: SourceFileIdSchema,
      ...multipartCompletion,
      sha256: sha256Input,
    },
  }),
  set_image_role: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Assign an existing image of this owner as artwork or artist heroBackground. Use null to clear the role. Previous images are retained.",
    input: {
      baseRevision: baseRevisionInput,
      ...ImageRoleReplaceCommandSchema.omit({ type: true }).shape,
    },
  }),
  update_image: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Rename an image, or give it a role (artwork, artist heroBackground) or null for none. Another image with that role keeps its file but loses the role.",
    input: {
      imageId: ImageIdSchema,
      baseRevision: baseRevisionInput,
      patch: ImageUpdateCommandSchema.shape.patch,
    },
  }),
  move_image: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Move an image to another album, artist or playlist, optionally with a role there.",
    input: {
      ...commandFields(ImageMoveCommandSchema.shape),
      baseRevision: baseRevisionInput,
    },
  }),
  delete_image: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description: `Delete an image and its file. ${IN_THE_TRASH} Confirm with the user first.`,
    input: {
      imageId: ImageIdSchema,
      baseRevision: baseRevisionInput,
    },
  }),
} as const;

export function imageHandlers(client: AgentClient): HandlersOf<typeof imageTools> {
  const { request, snapshot, apply } = client;

  const { staged } = uploadSteps(client);

  return {
    async list_images({ owner }) {
      const { entities, revision } = await snapshot();
      const images = entities.flatMap((e) =>
        e.entityType === "image" && e.owner.type === owner.type && e.owner.id === owner.id
          ? [
              {
                id: e.id,
                name: e.name,
                role: e.role,
                width: e.width,
                height: e.height,
                hasOriginal: e.downloadPath !== null,
              },
            ]
          : [],
      );
      return ok({
        revision,
        images,
      });
    },

    async prepare_image_upload({ owner, name, ...file }) {
      const { entities, revision } = await snapshot();
      if (!entities.some((e) => e.entityType === owner.type && e.id === owner.id)) {
        return err({
          missing: true,
          revision,
        });
      }
      const body = CreateUploadRequestSchema.parse({
        ...file,
        kind: "image",
        imageOwner: owner,
        imageName: name,
        imageRole: null,
      });
      return staged(
        data(CreateUploadApiResponseSchema.parse(await request("/uploads", body))),
        body.byteSize,
      );
    },

    async finish_image_upload({ sourceId, sourceFileId, sha256, ...multipart }) {
      const path = "/uploads/" + sourceId;
      const completed = data(
        CompleteUploadResponseSchema.parse(
          await request(
            path + "/" + sourceFileId + "/complete",
            completion(sourceFileId, sha256, multipart),
          ),
        ),
      );
      if (completed.outcome === "queued") {
        return ok({
          job: completed.job,
        });
      }
      return ok(
        data(
          CommitUploadSourceResponseSchema.parse(
            await request(path + "/commit", {
              sourceFileIds: [sourceFileId],
              transcode: "cloud",
            }),
          ),
        ),
      );
    },

    async set_image_role({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        type: "image.role.replace",
        ...fields,
      });
    },

    async update_image({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "image.update",
      });
    },

    async move_image({ baseRevision, ...fields }) {
      return apply(baseRevision, {
        ...fields,
        type: "image.move",
      });
    },

    async delete_image({ baseRevision, imageId }) {
      return apply(baseRevision, {
        type: "image.delete",
        imageId,
      });
    },
  };
}
