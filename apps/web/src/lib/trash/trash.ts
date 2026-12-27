import { MediaArchiveLinkSchema } from "@streamist/core/api";
import {
  TRASH_RESTORE_REQUIRES,
  TrashListSchema,
  TrashPurgeResultSchema,
  TrashRestoreResultSchema,
  type TrashEntry,
} from "@streamist/core/maintenance";
import { z } from "zod";

import { ApiRequestError, requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { startDownload } from "#lib/download.ts";
import { apiErrorMessage } from "#lib/i18n.ts";

const success = <T extends z.ZodType>(schema: T) =>
  z.object({
    ok: z.literal(true),
    data: schema,
  });

export async function getTrash(client: ClientContext): Promise<TrashEntry[]> {
  return success(TrashListSchema).parse(await requestJson(client, "/manage/library/trash")).data
    .entries;
}

/**
 * Restores a trash entry. If a dependent parent (album or artist) is also in the trash, returns
 * `{ restored: false, requires }` listing the parent trash IDs to restore first (empty if purged).
 */
export async function restoreTrash(
  client: ClientContext,
  trashId: string,
): Promise<{ restored: true } | { restored: false; requires: string[] }> {
  const path = `/manage/library/trash/${encodeURIComponent(trashId)}/restore`;
  const response = await client.api.request(path, { method: "POST" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const refusal = z
      .object({
        error: z.object({
          code: z.string().optional(),
          requires: z.array(z.string()).optional(),
        }),
      })
      .safeParse(body);
    if (refusal.success && refusal.data.error.code === TRASH_RESTORE_REQUIRES) {
      return {
        restored: false,
        requires: refusal.data.error.requires ?? [],
      };
    }
    throw new ApiRequestError(
      response.status,
      apiErrorMessage(refusal.success ? refusal.data.error : body, response.status),
    );
  }
  success(TrashRestoreResultSchema).parse(body);
  return {
    restored: true,
  };
}

/** Permanently purges a single trash entry, or empties the entire trash when `trashId` is omitted. */
export async function purgeTrash(client: ClientContext, trashId?: string): Promise<number> {
  const path =
    trashId === undefined
      ? "/manage/library/trash"
      : `/manage/library/trash/${encodeURIComponent(trashId)}`;
  return success(TrashPurgeResultSchema).parse(
    await requestJson(client, path, {
      method: "DELETE",
    }),
  ).data.purged;
}

/**
 * Triggers a server-streamed ZIP download of original files still held by a trash entry, returning
 * the number of files in the archive.
 */
export async function downloadTrashOriginals(
  client: ClientContext,
  trashId: string,
): Promise<number> {
  const link = success(MediaArchiveLinkSchema).parse(
    await requestJson(client, `/manage/library/trash/${encodeURIComponent(trashId)}/originals`, {
      method: "POST",
    }),
  ).data;
  startDownload(link.url, link.filename);
  return link.fileCount;
}
