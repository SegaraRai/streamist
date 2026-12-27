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
 * The instance's members, open invitations and backups, read with the page's own credentials so that the
 * first render already lists them. Null for anyone but the instance owner, and where they cannot
 * be read; the page then reads them itself.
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
      /** The time the backups are judged at, the same on the server and in the browser. */
      readAt: Date.now(),
    };
  } catch {
    return null;
  }
});
