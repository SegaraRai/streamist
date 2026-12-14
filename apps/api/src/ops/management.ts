import {
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  PasskeySummarySchema,
  PasskeyRenameRequestSchema,
  ProfileUpdateRequestSchema,
  LibraryProfileCreateRequestSchema,
  ProfileIdSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  RepairReportSchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { authenticate, currentSessionHash, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "../library/caller.ts";

export const management = new Hono<AppEnv>();

management.use("*", authenticate);

management.get("/profiles", requireScope("library:read"), (context) =>
  callerLibrary(context).profiles(libraryCaller(context)),
);

management.post("/profiles", requireScope("library:write"), async (context) => {
  const parsed = LibraryProfileCreateRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  return callerLibrary(context).createProfile(libraryCaller(context), parsed.data);
});

management.post("/profiles/active", requireScope("library:read"), async (context) => {
  const parsed = ProfileIdSchema.safeParse(
    (await context.req.json<{ profileId?: unknown }>()).profileId,
  );
  if (!parsed.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  const profilesResponse = await callerLibrary(context).profiles({
    ...libraryCaller(context),
    profileId: null,
  });
  const payload = await profilesResponse.json<{ data?: { profiles?: Array<{ id: string }> } }>();
  if (!payload.data?.profiles?.some(({ id }) => id === parsed.data)) {
    return context.json({ error: "Profile not found" }, 404);
  }
  const secure = context.env.STAGE === "local" ? "" : "; Secure";
  context.header(
    "set-cookie",
    `streamist_profile=${encodeURIComponent(parsed.data)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
  return context.json({ ok: true, data: { activeProfileId: parsed.data } });
});

management.get("/profiles/:profileId/rules", requireScope("library:read"), async (context) => {
  const parsed = ProfileIdSchema.safeParse(context.req.param("profileId"));
  if (!parsed.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  return callerLibrary(context).changeProfile(parsed.data, { type: "rules" });
});

management.put("/profiles/:profileId/rules", requireScope("library:write"), async (context) => {
  const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
  const body = LibraryProfileRulesReplaceRequestSchema.safeParse(await context.req.json());
  if (!profileId.success || !body.success) {
    return context.json({ error: "Invalid rules" }, 400);
  }
  return callerLibrary(context).changeProfile(profileId.data, {
    type: "replaceRules",
    body: body.data,
  });
});

management.patch("/profiles/:profileId", requireScope("library:write"), async (context) => {
  const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
  const body = LibraryProfileUpdateRequestSchema.safeParse(await context.req.json());
  if (!profileId.success || !body.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  return callerLibrary(context).changeProfile(profileId.data, { type: "update", body: body.data });
});

management.delete("/profiles/:profileId", requireScope("library:write"), async (context) => {
  const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
  if (!profileId.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  return callerLibrary(context).changeProfile(profileId.data, { type: "delete" });
});

management.get("/library/artist-merge-preview", requireScope("library:read"), (context) =>
  callerLibrary(context).previewArtistMerge(
    libraryCaller(context),
    context.req.query("sourceArtistId") ?? null,
    context.req.query("targetArtistId") ?? null,
  ),
);

management.post("/library/commands", requireScope("library:write"), async (context) => {
  const user = context.var.principal.user;
  const parsed = LibraryCommandEnvelopeSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  if (parsed.data.userId !== user.id) {
    return context.json({ error: "owner mismatch" }, 403);
  }
  const response = await callerLibrary(context).execute(libraryCaller(context), parsed.data);
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ ok?: boolean; data?: unknown }>();
  return context.json({ ok: true, data: LibraryCommandReceiptSchema.parse(body.data) });
});

management.patch("/account/profile", requireScope("account:write"), async (context) => {
  const user = context.var.principal.user;
  const parsed = ProfileUpdateRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  const displayName = parsed.data.displayName ?? user.displayName;
  const locale = parsed.data.locale ?? user.locale;
  await context.env.ACCOUNTS.prepare(
    "UPDATE users SET display_name = ?, locale = ?, updated_at = ? WHERE id = ?",
  )
    .bind(displayName, locale, Date.now(), user.id)
    .run();
  return context.json({ ok: true, data: { displayName, locale } });
});

management.get("/account/sessions", requireScope("account:read"), async (context) => {
  const user = context.var.principal.user;
  const currentHash = await currentSessionHash(context.req.raw);
  const rows = await context.env.ACCOUNTS.prepare(
    `SELECT id, token_hash, created_at, last_seen_at, expires_at, user_agent
       FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`,
  )
    .bind(user.id, Date.now())
    .all<{
      id: string;
      token_hash: string;
      created_at: number;
      last_seen_at: number;
      expires_at: number;
      user_agent: string | null;
    }>();
  const sessions = rows.results.map((row) =>
    SessionSummarySchema.parse({
      id: row.id,
      createdAt: new Date(row.created_at).toISOString(),
      lastSeenAt: new Date(row.last_seen_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      userAgent: row.user_agent,
      current: row.token_hash === currentHash,
    }),
  );
  return context.json({ ok: true, data: { sessions } });
});

management.delete(
  "/account/sessions/:sessionId",
  requireScope("account:write"),
  async (context) => {
    const user = context.var.principal.user;
    const currentHash = await currentSessionHash(context.req.raw);
    const session = await context.env.ACCOUNTS.prepare(
      "SELECT token_hash FROM sessions WHERE id = ? AND user_id = ?",
    )
      .bind(context.req.param("sessionId"), user.id)
      .first<{ token_hash: string }>();
    if (!session) {
      return context.json({ error: "session not found" }, 404);
    }
    const result = await context.env.ACCOUNTS.prepare(
      "DELETE FROM sessions WHERE id = ? AND user_id = ?",
    )
      .bind(context.req.param("sessionId"), user.id)
      .run();
    if (result.meta.changes !== 1) {
      return context.json({ error: "session not found" }, 404);
    }
    return context.json({
      ok: true,
      data: SessionRevokeResultSchema.parse({ revokedCurrent: session.token_hash === currentHash }),
    });
  },
);

management.get("/account/passkeys", requireScope("account:read"), async (context) => {
  const user = context.var.principal.user;
  const rows = await context.env.ACCOUNTS.prepare(
    `SELECT id, name, created_at, device_type, backed_up, transports
       FROM passkeys WHERE user_id = ? ORDER BY created_at`,
  )
    .bind(user.id)
    .all<{
      id: string;
      name: string;
      created_at: number;
      device_type: string;
      backed_up: number;
      transports: string;
    }>();
  const passkeys = rows.results.map((row) =>
    PasskeySummarySchema.parse({
      id: row.id,
      name: row.name,
      createdAt: new Date(row.created_at).toISOString(),
      deviceType: row.device_type,
      backedUp: row.backed_up === 1,
      transports: JSON.parse(row.transports),
    }),
  );
  return context.json({ ok: true, data: { passkeys } });
});

management.patch("/account/passkeys/:passkeyId", requireScope("account:write"), async (context) => {
  const user = context.var.principal.user;
  const parsed = PasskeyRenameRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  const result = await context.env.ACCOUNTS.prepare(
    "UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?",
  )
    .bind(parsed.data.name, context.req.param("passkeyId"), user.id)
    .run();
  if (result.meta.changes !== 1) {
    return context.json({ error: "passkey not found" }, 404);
  }
  return context.json({ ok: true, data: { id: context.req.param("passkeyId"), ...parsed.data } });
});

management.delete(
  "/account/passkeys/:passkeyId",
  requireScope("account:write"),
  async (context) => {
    const user = context.var.principal.user;
    const result = await context.env.ACCOUNTS.prepare(
      `DELETE FROM passkeys
      WHERE id = ? AND user_id = ?
        AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) > 1`,
    )
      .bind(context.req.param("passkeyId"), user.id, user.id)
      .run();
    if (result.meta.changes !== 1) {
      return context.json({ error: "passkey not found or is the final passkey" }, 409);
    }
    return context.body(null, 204);
  },
);

management.get("/library/usage", requireScope("library:read"), async (context) => {
  const library = callerLibrary(context);
  const response = await library.usage();
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ data?: unknown }>();
  return context.json({ ok: true, data: LibraryUsageSchema.parse(body.data) });
});

management.get("/library/repair", requireScope("library:read"), async (context) => {
  const library = callerLibrary(context);
  const response = await library.repair(false);
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ data?: unknown }>();
  return context.json({ ok: true, data: RepairReportSchema.parse(body.data) });
});

management.post("/library/repair", requireScope("library:write"), async (context) => {
  const library = callerLibrary(context);
  const response = await library.repair(true);
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ data?: unknown }>();
  return context.json({ ok: true, data: RepairReportSchema.parse(body.data) });
});

management.post("/library/reconcile/deletions", requireScope("library:write"), async (context) => {
  const library = callerLibrary(context);
  const response = await library.reconcileDeletions();
  if (!response.ok) {
    return response;
  }
  const body = await response.json<{ data?: unknown }>();
  return context.json({
    ok: true,
    data: ObjectReconciliationReportSchema.parse(body.data),
  });
});
