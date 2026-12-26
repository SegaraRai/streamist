// The instance's members, the registration links that add them, and how its daily backups
// went. The routes require the `members` scopes, which only the instance owner holds.

import { LIMITS, LIMIT_EXCEEDED } from "@streamist/core/limits";
import {
  INVITATION_EXPIRY_DAYS,
  InvitationCreateRequestSchema,
  InvitationCreatedSchema,
  InvitationSummarySchema,
  MemberSummarySchema,
} from "@streamist/core/management";
import { Hono } from "hono";
import { z } from "zod";

import countOpenInvitations from "../accounts-db/auth/count-open-invitations.sql";
import countOtherInvitations from "../accounts-db/auth/count-other-invitations.sql";
import createInvitation from "../accounts-db/auth/create-invitation.sql";
import createOpenInvitation from "../accounts-db/auth/create-open-invitation.sql";
import findInvitationFor from "../accounts-db/auth/find-invitation-for.sql";
import listInvitations from "../accounts-db/auth/list-invitations.sql";
import listMembers from "../accounts-db/auth/list-members.sql";
import revokeInvitation from "../accounts-db/auth/revoke-invitation.sql";
import { backupStatus } from "../ops/backups.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import { defineAppHandler, requireScope, type AppEnv } from "./principal.ts";

export const INVITATION_MILLIS = INVITATION_EXPIRY_DAYS * 24 * 60 * 60 * 1_000;

interface InvitationRow {
  id: string | null;
  username: string | null;
  created_at: number | null;
  expires_at: number;
}

const iso = (millis: number) => new Date(millis).toISOString();

function invitationSummary(row: InvitationRow) {
  return InvitationSummarySchema.parse({
    id: row.id,
    username: row.username,
    createdAt: iso(row.created_at ?? 0),
    expiresAt: iso(row.expires_at),
  });
}

/** Mounted under the management routes, which authenticate every request. */
export const instance = new Hono<AppEnv>();

instance.get("/members", requireScope("members:read"), async (context) => {
  const results = await listMembers.run(context.env.ACCOUNTS);
  const members = results.map((row) =>
    MemberSummarySchema.parse({
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      owner: row.is_owner === 1,
      createdAt: iso(row.created_at),
      lastActiveAt: row.last_active_at > 0 ? iso(row.last_active_at) : null,
    }),
  );
  return context.json({
    ok: true,
    data: {
      members,
    },
  });
});

instance.get("/backups", requireScope("members:read"), async (context) => {
  return context.json({
    ok: true,
    data: await backupStatus(context.env.ACCOUNTS, Date.now()),
  });
});

instance.get("/invitations", requireScope("members:read"), async (context) => {
  const results = await listInvitations.run(context.env.ACCOUNTS, {
    now: Date.now(),
  });
  return context.json({
    ok: true,
    data: {
      invitations: results.map(invitationSummary),
    },
  });
});

instance.post(
  "/invitations",
  requireScope("members:write"),
  defineAppHandler({ json: InvitationCreateRequestSchema })(async (context, { json }) => {
    const { username } = json;
    const now = Date.now();
    const open =
      username === null
        ? await countOpenInvitations.run(context.env.ACCOUNTS, { now })
        : await countOtherInvitations.run(context.env.ACCOUNTS, { now, username });
    if (open.count >= LIMITS.openInvitations) {
      return jsonError(
        `At most ${String(LIMITS.openInvitations)} registration links can be open`,
        409,
        LIMIT_EXCEEDED,
      );
    }
    const replaced =
      username !== null &&
      (
        await findInvitationFor.run(context.env.ACCOUNTS, {
          now,
          username,
        })
      ).length > 0;
    const code = randomToken();
    const row: InvitationRow = {
      id: crypto.randomUUID().replaceAll("-", ""),
      username,
      created_at: now,
      expires_at: now + INVITATION_MILLIS,
    };
    const tokenHash = await sha256(code);
    const inserted =
      username === null
        ? await createOpenInvitation.run(context.env.ACCOUNTS, {
            tokenHash,
            expiresAt: row.expires_at,
            id: row.id,
            createdAt: row.created_at,
          })
        : await createInvitation.run(context.env.ACCOUNTS, {
            tokenHash,
            username,
            expiresAt: row.expires_at,
            id: row.id,
            createdAt: row.created_at,
          });
    if (!inserted) {
      return jsonError("Username unavailable", 409, "username_unavailable");
    }
    return context.json(
      {
        ok: true,
        data: InvitationCreatedSchema.parse({
          invitation: invitationSummary(row),
          url: `${context.env.APP_ORIGIN}/register#code=${encodeURIComponent(code)}`,
          replaced,
        }),
      },
      201,
    );
  }),
);

instance.delete(
  "/invitations/:invitationId",
  requireScope("members:write"),
  defineAppHandler({
    param: z.object({
      invitationId: z.string().min(1),
    }),
  })(async (context, { param }) => {
    const revoked = await revokeInvitation.run(context.env.ACCOUNTS, {
      id: param.invitationId,
    });
    if (!revoked) {
      return context.json({ error: "invitation not found" }, 404);
    }
    return context.json({
      ok: true,
      data: {
        revoked: true,
      },
    });
  }),
);
