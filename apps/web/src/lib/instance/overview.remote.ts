import { query } from "$app/server";
import { InvitationSummarySchema, MemberSummarySchema } from "@streamist/core/account";
import { BackupStatusSchema } from "@streamist/core/maintenance";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

const answer = <T extends z.ZodRawShape>(shape: T) =>
  z.object({
    ok: z.literal(true),
    data: z.object(shape),
  });

/**
 * Fetches instance members, open invitations, and backup status during SSR using the page's
 * credentials. Returns null for non-owners or on failure, in which case the client fetches them.
 */
export const getInstanceOverview = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    const [members, invitations, backups] = await Promise.all([
      read("/manage/instance/members"),
      read("/manage/instance/invitations"),
      read("/manage/instance/backups"),
    ]);
    if (!members || !invitations) {
      return null;
    }
    return {
      members: answer({
        members: z.array(MemberSummarySchema),
      }).parse(members).data.members,
      invitations: answer({
        invitations: z.array(InvitationSummarySchema),
      }).parse(invitations).data.invitations,
      backups:
        z.object({ ok: z.literal(true), data: BackupStatusSchema }).safeParse(backups).data?.data ??
        null,
      /** Timestamp used to evaluate backup freshness consistently between SSR and hydration. */
      readAt: Date.now(),
    };
  } catch {
    return null;
  }
});
