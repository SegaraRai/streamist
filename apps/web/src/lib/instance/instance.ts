import { msg } from "@lingui/core/macro";
import {
  InvitationCreatedSchema,
  InvitationSummarySchema,
  LIMITS,
  MemberSummarySchema,
} from "@streamist/core";
import { z } from "zod";

import { requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";

export type Member = z.infer<typeof MemberSummarySchema>;
export type Invitation = z.infer<typeof InvitationSummarySchema>;
export type CreatedInvitation = z.infer<typeof InvitationCreatedSchema>;

const ok = <T extends z.ZodType>(data: T) => z.object({ ok: z.literal(true), data });

export async function getMembers(client: ClientContext): Promise<Member[]> {
  return ok(z.object({ members: z.array(MemberSummarySchema) })).parse(
    await requestJson(client, "/manage/instance/members"),
  ).data.members;
}

export async function getInvitations(client: ClientContext): Promise<Invitation[]> {
  return ok(z.object({ invitations: z.array(InvitationSummarySchema) })).parse(
    await requestJson(client, "/manage/instance/invitations"),
  ).data.invitations;
}

/**
 * Makes a registration link. The two refusals the owner can act on get messages of their own:
 * too many open links, and a username a member already has.
 */
export async function createInvitation(
  client: ClientContext,
  username: string | null,
): Promise<CreatedInvitation> {
  const response = await client.api.request("/manage/instance/invitations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    return ok(InvitationCreatedSchema).parse(body).data;
  }
  const code = z.object({ error: z.object({ code: z.string() }) }).safeParse(body).data?.error.code;
  if (code === "limit_exceeded") {
    throw new LocalizedError(
      msg`${LIMITS.openInvitations} invitation links are already open. Revoke one to make another.`,
    );
  }
  if (code === "username_unavailable") {
    throw new LocalizedError(msg`A member already has this username.`);
  }
  throw new LocalizedError(msg`The invitation link could not be made.`);
}

export async function revokeInvitation(client: ClientContext, id: string): Promise<void> {
  await requestJson(client, `/manage/instance/invitations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
