import {
  MediaArchiveLinkSchema,
  TRASH_RESTORE_REQUIRES,
  TrashListSchema,
  TrashPurgeResultSchema,
  TrashRestoreResultSchema,
  type TrashEntry,
} from "@streamist/core";
import { z } from "zod";

import { ApiRequestError, fixturesEnabled, requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { startDownload } from "#lib/download.ts";
import { apiErrorMessage } from "#lib/i18n.ts";

const success = <T extends z.ZodType>(schema: T) =>
  z.object({
    ok: z.literal(true),
    data: schema,
  });

/** The trash of a fixture build: what the fixture account menu's library had deleted. */
async function fixtureTrash(): Promise<TrashEntry[]> {
  return (await import("#fixtures")).fixtureTrash;
}

export async function getTrash(client: ClientContext): Promise<TrashEntry[]> {
  if (fixturesEnabled) {
    return [...(await fixtureTrash())];
  }
  return success(TrashListSchema).parse(await requestJson(client, "/manage/library/trash")).data
    .entries;
}

/**
 * Restores a deletion. A deletion whose album or artist was deleted after it waits for those: the
 * answer names the deletions to restore first, none when they were purged.
 */
export async function restoreTrash(
  client: ClientContext,
  trashId: string,
): Promise<{ restored: true } | { restored: false; requires: string[] }> {
  if (fixturesEnabled) {
    const trash = await fixtureTrash();
    const index = trash.findIndex(({ id }) => id === trashId);
    if (index >= 0) {
      trash.splice(index, 1);
    }
    return { restored: true };
  }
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
      return { restored: false, requires: refusal.data.error.requires ?? [] };
    }
    throw new ApiRequestError(
      response.status,
      apiErrorMessage(refusal.success ? refusal.data.error : body, response.status),
    );
  }
  success(TrashRestoreResultSchema).parse(body);
  return { restored: true };
}

/** Purges one deletion, or the whole trash with no id. Nothing brings it back. */
export async function purgeTrash(client: ClientContext, trashId?: string): Promise<number> {
  if (fixturesEnabled) {
    const trash = await fixtureTrash();
    const kept = trash.filter(({ id }) => trashId !== undefined && id !== trashId);
    const purged = trash.length - kept.length;
    trash.splice(0, trash.length, ...kept);
    return purged;
  }
  const path =
    trashId === undefined
      ? "/manage/library/trash"
      : `/manage/library/trash/${encodeURIComponent(trashId)}`;
  return success(TrashPurgeResultSchema).parse(
    await requestJson(client, path, { method: "DELETE" }),
  ).data.purged;
}

/**
 * Downloads a ZIP of the originals a deletion still holds, streamed by the server straight to the
 * browser's download manager. Returns how many files it holds.
 */
export async function downloadTrashOriginals(
  client: ClientContext,
  trashId: string,
): Promise<number> {
  if (fixturesEnabled) {
    return 1;
  }
  const link = success(MediaArchiveLinkSchema).parse(
    await requestJson(client, `/manage/library/trash/${encodeURIComponent(trashId)}/originals`, {
      method: "POST",
    }),
  ).data;
  startDownload(link.url, link.filename);
  return link.fileCount;
}
