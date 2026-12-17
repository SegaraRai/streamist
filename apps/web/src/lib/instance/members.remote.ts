import { query } from "$app/server";
import { InvitationSummarySchema, MemberSummarySchema } from "@streamist/core";
import { z } from "zod";

import { pageApi } from "#lib/server/page-api.ts";

const answer = <T extends z.ZodRawShape>(shape: T) =>
  z.object({
    ok: z.literal(true),
    data: z.object(shape),
  });

/**
 * The instance's members and open invitations, read with the page's own credentials so that the
 * first render already lists them. Null for anyone but the instance owner, and where they cannot
 * be read; the page then reads them itself.
 */
export const getMembersOverview = query(async () => {
  const read = pageApi();
  if (!read) {
    return null;
  }
  try {
    const [members, invitations] = await Promise.all([
      read("/manage/instance/members"),
      read("/manage/instance/invitations"),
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
    };
  } catch {
    return null;
  }
});
