import { z } from "zod";

import { MediaArchiveLinkSchema } from "../../api/api.ts";
import { BackupStatusSchema } from "../../maintenance/backups.ts";
import { RepairReportSchema } from "../../maintenance/repair.ts";
import { TrashListSchema, TrashRestoreResultSchema } from "../../maintenance/trash.ts";
import { LibraryUsageSchema, ObjectReconciliationReportSchema } from "../../maintenance/usage.ts";
import { answerData, assertOk, err, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

const trashIdInput = z.string().min(1).describe("Trash entry ID from list_trash.");

export const maintenanceTools = {
  list_trash: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "List restorable trash entries, newest first, including what was deleted and its permanent purge timestamp.",
    input: {},
  }),
  get_trash_originals: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Generate a temporary download URL (valid for ~15 minutes) for a ZIP archive of the original uploaded files still retained by a trash entry (e.g., when restoration is not possible). Fetch via GET without an Authorization header; downloads as an attachment and expires once purged. Keep the URL private.",
    input: {
      trashId: trashIdInput,
    },
  }),
  restore_trash: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Restore a trash entry from list_trash. If a parent entity (e.g., a track's album) was also deleted, the response lists the prerequisite trash entry IDs to restore first.",
    input: {
      trashId: trashIdInput,
    },
  }),
  get_library_usage: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Return counts of library entities, storage usage in bytes for original and transcoded files, job counts by status, trash usage, and files pending deletion.",
    input: {},
  }),
  check_library: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Scan for library inconsistencies (dangling playlist entries or images, unreferenced artists, missing or orphaned stored files, and obsolete image variants). Read-only; run repair_library to fix reported issues.",
    input: {},
  }),
  repair_library: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Repair issues reported by check_library: remove dangling references and unreferenced artists, queue orphaned files for deletion, requeue stuck jobs, and regenerate obsolete image variants from originals. Confirm with the user first.",
    input: {},
  }),
  get_backup_status: tool({
    scopes: ["members:read"],
    effect: "read",
    description:
      "Return the status of the instance's backups: the latest run outcome, whether all libraries succeeded (with failure reasons if not), the last complete backup timestamp, the next scheduled run, and whether a backup can be started now. Only the instance owner may call this tool.",
    input: {},
  }),
  start_backup: tool({
    scopes: ["members:read", "members:write"],
    effect: "additive",
    description:
      "Start a backup of the accounts and every library now, in addition to the daily one. Returns once it has started; call get_backup_status until the latest run is no longer `running`. Fails with `backup_running` while a backup runs, and with `backup_scheduled` close to the daily one. Only the instance owner may call this tool.",
    input: {},
  }),
} as const;

export function maintenanceHandlers(client: AgentClient): HandlersOf<typeof maintenanceTools> {
  const { request, send } = client;

  return {
    async list_trash() {
      return ok(answerData(await request("/manage/library/trash"), TrashListSchema));
    },

    async get_trash_originals({ trashId }) {
      const response = await send(
        `/manage/library/trash/${encodeURIComponent(trashId)}/originals`,
        "POST",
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
      assertOk(response);
      return ok(answerData(await response.json(), MediaArchiveLinkSchema));
    },

    async restore_trash({ trashId }) {
      const response = await send(
        `/manage/library/trash/${encodeURIComponent(trashId)}/restore`,
        "POST",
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
      assertOk(response);
      return ok(answerData(await response.json(), TrashRestoreResultSchema));
    },

    async get_library_usage() {
      return ok(answerData(await request("/manage/library/usage"), LibraryUsageSchema));
    },

    async check_library() {
      return ok(answerData(await request("/manage/library/repair"), RepairReportSchema));
    },

    async repair_library() {
      const repaired = answerData(await request("/manage/library/repair", {}), RepairReportSchema);
      // Immediately reconcile objects queued for deletion by the repair instead of waiting for the scheduled pass.
      const deleted = answerData(
        await request("/manage/library/reconcile/deletions", {}),
        ObjectReconciliationReportSchema,
      );
      return ok({
        ...repaired,
        deletions: deleted,
      });
    },

    async get_backup_status() {
      return ok(answerData(await request("/manage/instance/backups"), BackupStatusSchema));
    },

    async start_backup() {
      const response = await send("/manage/instance/backups", "POST");
      if (response.status === 409) {
        const { error } = z
          .object({
            error: z.object({
              message: z.string(),
              code: z.string(),
            }),
          })
          .parse(await response.json());
        return err(error);
      }
      assertOk(response);
      return ok(answerData(await response.json(), BackupStatusSchema));
    },
  };
}
