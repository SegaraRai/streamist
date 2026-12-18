// The instance's members, the registration links that add them, and how its daily backups
// went. The routes require the `members` scopes, which only the instance owner holds.

import {
  InvitationCreateRequestSchema,
  InvitationCreatedSchema,
  InvitationSummarySchema,
  LIMITS,
  LIMIT_EXCEEDED,
  MemberSummarySchema,
} from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { backupStatus } from "../ops/backups.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import { requireScope, type AppEnv } from "./principal.ts";

export const INVITATION_MILLIS = 7 * 24 * 60 * 60 * 1_000;

/**
 * Lists the members, with when each last used a browser session or connected app. Binds
 * nothing.
 */
export const listMembers = `SELECT u.id, u.username, u.display_name, u.is_owner, u.created_at,
       MAX(
         COALESCE((SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id), 0),
         COALESCE((SELECT MAX(r.created_at) FROM oauth_refresh_tokens r WHERE r.user_id = u.id), 0)
       ) AS last_active_at
  FROM users u
 ORDER BY u.is_owner DESC, u.created_at`;

/** Lists the unused links that add a member. Binds the current time. */
export const listInvitations = `SELECT id, username, created_at, expires_at
  FROM account_invitations
 WHERE owner = 0 AND expires_at > ?
 ORDER BY created_at DESC`;

/**
 * Counts the unused links that a new one would not replace. Binds the current time and the
 * username, or null.
 */
export const countOtherInvitations = `SELECT COUNT(*) AS count FROM account_invitations
  WHERE owner = 0 AND expires_at > ?1 AND (?2 IS NULL OR username IS NOT ?2 COLLATE NOCASE)`;

/** Whether an unused link already names the username. Binds the current time and the username. */
export const findInvitationFor = `SELECT 1 FROM account_invitations
  WHERE owner = 0 AND expires_at > ? AND username = ? COLLATE NOCASE`;

/**
 * Adds a link, or replaces the one that names the same username. Nothing is added when a member
 * has that username. Binds the code hash, username, expiry, id and creation time.
 */
export const createInvitation = `INSERT INTO account_invitations
    (token_hash, username, owner, expires_at, id, created_at)
  SELECT ?1, ?2, 0, ?3, ?4, ?5
   WHERE ?2 IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE username = ?2 COLLATE NOCASE)
  ON CONFLICT(username) DO UPDATE SET
    token_hash = excluded.token_hash, username = excluded.username,
    expires_at = excluded.expires_at, id = excluded.id, created_at = excluded.created_at`;

/** Revokes a link that adds a member. Binds its id. */
export const revokeInvitation = `DELETE FROM account_invitations WHERE owner = 0 AND id = ?`;

interface MemberRow {
  id: string;
  username: string;
  display_name: string;
  is_owner: number;
  created_at: number;
  last_active_at: number;
}

interface InvitationRow {
  id: string;
  username: string | null;
  created_at: number;
  expires_at: number;
}

const iso = (millis: number) => new Date(millis).toISOString();

function invitationSummary(row: InvitationRow) {
  return InvitationSummarySchema.parse({
    id: row.id,
    username: row.username,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
  });
}

/** Mounted under the management routes, which authenticate every request. */
export const instance = new Hono<AppEnv>();

instance.get("/members", requireScope("members:read"), async (context) => {
  const { results } = await context.env.ACCOUNTS.prepare(listMembers).all<MemberRow>();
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
  const { results } = await context.env.ACCOUNTS.prepare(listInvitations)
    .bind(Date.now())
    .all<InvitationRow>();
  return context.json({
    ok: true,
    data: {
      invitations: results.map(invitationSummary),
    },
  });
});

instance.post("/invitations", requireScope("members:write"), async (context) => {
  const parsed = InvitationCreateRequestSchema.safeParse(
    await context.req.json().catch(() => ({})),
  );
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  const { username } = parsed.data;
  const now = Date.now();
  const open = await context.env.ACCOUNTS.prepare(countOtherInvitations)
    .bind(now, username)
    .first<{ count: number }>();
  if ((open?.count ?? 0) >= LIMITS.openInvitations) {
    return jsonError(
      `At most ${String(LIMITS.openInvitations)} registration links can be open`,
      409,
      LIMIT_EXCEEDED,
    );
  }
  const replaced =
    username !== null &&
    (await context.env.ACCOUNTS.prepare(findInvitationFor).bind(now, username).first()) !== null;
  const code = randomToken();
  const row: InvitationRow = {
    id: crypto.randomUUID().replaceAll("-", ""),
    username,
    created_at: now,
    expires_at: now + INVITATION_MILLIS,
  };
  const result = await context.env.ACCOUNTS.prepare(createInvitation)
    .bind(await sha256(code), username, row.expires_at, row.id, row.created_at)
    .run();
  if (!result.meta.changes) {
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
});

instance.delete("/invitations/:invitationId", requireScope("members:write"), async (context) => {
  const result = await context.env.ACCOUNTS.prepare(revokeInvitation)
    .bind(context.req.param("invitationId"))
    .run();
  if (result.meta.changes !== 1) {
    return context.json({ error: "invitation not found" }, 404);
  }
  return context.json({
    ok: true,
    data: {
      revoked: true,
    },
  });
});
