import { z } from "zod";

import { MediaArchiveLinkSchema } from "../../api.ts";
import {
  BackupStatusSchema,
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  RepairReportSchema,
  TrashListSchema,
  TrashRestoreResultSchema,
} from "../../management/management.ts";
import { err, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

const trashIdInput = z.string().min(1).describe("A deletion's ID, as list_trash lists it.");

export const maintenanceTools = {
  list_trash: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Deletions that can still be restored, newest first, with what each removed and when it is purged for good.",
    input: {},
  }),
  get_trash_originals: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Create a temporary download URL (about 15 minutes) for a ZIP of the uploaded originals a deletion in list_trash still holds, such as when it cannot be restored. GET it without Authorization; it downloads as an attachment and stops working once the deletion is purged. Keep the URL private.",
    input: {
      trashId: trashIdInput,
    },
  }),
  restore_trash: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Restore a deletion from list_trash. If what it belonged to was deleted too, such as a track's album, the answer names the deletions to restore first.",
    input: {
      trashId: trashIdInput,
    },
  }),
  get_library_usage: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Count the library's entities, the bytes of original and transcoded files, jobs by status, what the trash keeps, and files waiting to be deleted.",
    input: {},
  }),
  check_library: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Look for inconsistencies, such as playlist entries or images whose track or owner is gone, artists that nothing credits any more, stored files that are missing or unused, and images rendered at sizes Streamist no longer makes. Changes nothing; repair_library fixes what it finds.",
    input: {},
  }),
  repair_library: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Fix what check_library finds: remove dangling references and artists that nothing credits, queue unused files for deletion, requeue stuck jobs and render images of old sizes again from their originals. Confirm with the user first.",
    input: {},
  }),
  get_backup_status: tool({
    scopes: ["members:read"],
    effect: "read",
    description:
      "See how the daily backup of this Streamist instance went: the latest run, whether it wrote every library and why not, when the last complete one finished, and when the next is due. Only the instance owner may.",
    input: {},
  }),
} as const;

export function maintenanceHandlers(client: AgentClient): HandlersOf<typeof maintenanceTools> {
  const { request, runtime } = client;

  return {
    async list_trash() {
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: TrashListSchema,
          })
          .parse(await request("/manage/library/trash")).data,
      );
    },

    async get_trash_originals({ trashId }) {
      const response = await runtime.fetch(
        `/manage/library/trash/${encodeURIComponent(trashId)}/originals`,
        {
          method: "POST",
        },
      );
      if (response.status === 404) {
        const { error } = z
          .object({
            error: z.object({
              message: z.string(),
            }),
          })
          .parse(await response.json());
        return err(error);
      }
      if (!response.ok) {
        throw new Error("Streamist HTTP " + response.status);
      }
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: MediaArchiveLinkSchema,
          })
          .parse(await response.json()).data,
      );
    },

    async restore_trash({ trashId }) {
      const response = await runtime.fetch(
        `/manage/library/trash/${encodeURIComponent(trashId)}/restore`,
        {
          method: "POST",
        },
      );
      if (response.status === 404 || response.status === 409) {
        const { error } = z
          .object({
            error: z.object({
              message: z.string(),
              code: z.string().optional(),
              requires: z.array(z.string()).optional(),
            }),
          })
          .parse(await response.json());
        return err(error);
      }
      if (!response.ok) {
        throw new Error("Streamist HTTP " + response.status);
      }
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: TrashRestoreResultSchema,
          })
          .parse(await response.json()).data,
      );
    },

    async get_library_usage() {
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: LibraryUsageSchema,
          })
          .parse(await request("/manage/library/usage")).data,
      );
    },

    async check_library() {
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: RepairReportSchema,
          })
          .parse(await request("/manage/library/repair")).data,
      );
    },

    async repair_library() {
      const repaired = z
        .object({
          ok: z.literal(true),
          data: RepairReportSchema,
        })
        .parse(await request("/manage/library/repair", {})).data;
      // What the repair queued for deletion goes now rather than in the next scheduled pass.
      const deleted = z
        .object({
          ok: z.literal(true),
          data: ObjectReconciliationReportSchema,
        })
        .parse(await request("/manage/library/reconcile/deletions", {})).data;
      return ok({
        ...repaired,
        deletions: deleted,
      });
    },

    async get_backup_status() {
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: BackupStatusSchema,
          })
          .parse(await request("/manage/instance/backups")).data,
      );
    },
  };
}
