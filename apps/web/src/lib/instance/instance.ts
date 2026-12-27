import { msg } from "@lingui/core/macro";
import {
  InvitationCreatedSchema,
  InvitationSummarySchema,
  MemberSummarySchema,
} from "@streamist/core/account";
import { LIMITS } from "@streamist/core/limits";
import { BackupStatusSchema } from "@streamist/core/maintenance";
import { z } from "zod";

import { requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";

export type BackupStatus = z.infer<typeof BackupStatusSchema>;
export type Member = z.infer<typeof MemberSummarySchema>;
export type Invitation = z.infer<typeof InvitationSummarySchema>;
export type CreatedInvitation = z.infer<typeof InvitationCreatedSchema>;

const ok = <T extends z.ZodType>(data: T) =>
  z.object({
    ok: z.literal(true),
    data,
  });

export async function getMembers(client: ClientContext): Promise<Member[]> {
  return ok(z.object({ members: z.array(MemberSummarySchema) })).parse(
    await requestJson(client, "/manage/instance/members"),
  ).data.members;
}

export async function getBackups(client: ClientContext): Promise<BackupStatus> {
  return ok(BackupStatusSchema).parse(await requestJson(client, "/manage/instance/backups")).data;
}

/**
 * Whether the backups need the owner's attention: the latest run did not back up everything,
 * or nothing complete was written in the last two days.
 */
export function backupsNeedAttention(status: BackupStatus, now: number): boolean {
  const { latest, lastSucceededAt } = status;
  if (!latest) {
    return false;
  }
  if (latest.outcome !== "succeeded" && latest.outcome !== "running") {
    return true;
  }
  return !lastSucceededAt || now - Date.parse(lastSucceededAt) > 2 * 24 * 60 * 60 * 1_000;
}

export async function getInvitations(client: ClientContext): Promise<Invitation[]> {
  return ok(
    z.object({
      invitations: z.array(InvitationSummarySchema),
    }),
  ).parse(await requestJson(client, "/manage/instance/invitations")).data.invitations;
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
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      username,
    }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    return ok(InvitationCreatedSchema).parse(body).data;
  }
  const code = z
    .object({
      error: z.object({
        code: z.string(),
      }),
    })
    .safeParse(body).data?.error.code;
  if (code === "limit_exceeded") {
    throw new LocalizedError(
      msg`You already have ${LIMITS.openInvitations} open invitations. Revoke one to create another.`,
    );
  }
  if (code === "username_unavailable") {
    throw new LocalizedError(msg`A member already has this username.`);
  }
  throw new LocalizedError(msg`Could not create the link.`);
}

export async function revokeInvitation(client: ClientContext, id: string): Promise<void> {
  await requestJson(client, `/manage/instance/invitations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
