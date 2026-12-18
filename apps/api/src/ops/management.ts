import {
  AccountUpdateRequestSchema,
  GrantRenameRequestSchema,
  GrantRevokeResultSchema,
  GrantSummarySchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  PasskeyRenameRequestSchema,
  PasskeySummarySchema,
  ProfileIdSchema,
  RepairReportSchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
  TrashListSchema,
  TrashPurgeResultSchema,
  TrashRestoreResultSchema,
} from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { findGrant, listGrants, renameGrant, type GrantRow } from "../auth/grants.ts";
import { instance } from "../auth/members.ts";
import { grantClient, revokeFamily } from "../auth/oauth.ts";
import { authenticate, currentSessionHash, requireScope, type AppEnv } from "../auth/principal.ts";
import { currentSessionFirst } from "../auth/session-order.ts";
import { callerLibrary, libraryCaller, requireOwnerView } from "../library/caller.ts";
import { failureResponse, resultResponse } from "../library/result.ts";
import { archiveLink } from "../media/routes.ts";
import { limitSigning } from "./rate-limit.ts";

export const management = new Hono<AppEnv>();

management.use("*", authenticate);

management.route("/instance", instance);

management.get("/profiles", requireScope("library:read"), async (context) =>
  resultResponse(await callerLibrary(context).profiles(libraryCaller(context))),
);

management.post("/profiles", requireScope("library:write"), requireOwnerView, async (context) => {
  const parsed = LibraryProfileCreateRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  return resultResponse(
    await callerLibrary(context).createProfile(libraryCaller(context), parsed.data),
    201,
  );
});

management.post("/profiles/active", requireScope("library:read"), async (context) => {
  const parsed = ProfileIdSchema.safeParse(
    (await context.req.json<{ profileId?: unknown }>()).profileId,
  );
  if (!parsed.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  const { data } = await callerLibrary(context).profiles({
    ...libraryCaller(context),
    profileId: null,
  });
  if (!data.profiles.some(({ id }) => id === parsed.data)) {
    return context.json({ error: "Profile not found" }, 404);
  }
  const secure = context.env.STAGE === "local" ? "" : "; Secure";
  context.header(
    "set-cookie",
    `streamist_profile=${encodeURIComponent(parsed.data)}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
  return context.json({
    ok: true,
    data: {
      activeProfileId: parsed.data,
    },
  });
});

management.get("/profiles/:profileId/rules", requireScope("library:read"), async (context) => {
  const parsed = ProfileIdSchema.safeParse(context.req.param("profileId"));
  if (!parsed.success) {
    return context.json({ error: "Invalid profile" }, 400);
  }
  return resultResponse(
    await callerLibrary(context).changeProfile(parsed.data, {
      type: "rules",
    }),
  );
});

management.put(
  "/profiles/:profileId/rules",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
    const body = LibraryProfileRulesReplaceRequestSchema.safeParse(await context.req.json());
    if (!profileId.success || !body.success) {
      return context.json({ error: "Invalid rules" }, 400);
    }
    return resultResponse(
      await callerLibrary(context).changeProfile(profileId.data, {
        type: "replaceRules",
        body: body.data,
      }),
    );
  },
);

management.patch(
  "/profiles/:profileId",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
    const body = LibraryProfileUpdateRequestSchema.safeParse(await context.req.json());
    if (!profileId.success || !body.success) {
      return context.json({ error: "Invalid profile" }, 400);
    }
    return resultResponse(
      await callerLibrary(context).changeProfile(profileId.data, {
        type: "update",
        body: body.data,
      }),
    );
  },
);

management.delete(
  "/profiles/:profileId",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const profileId = ProfileIdSchema.safeParse(context.req.param("profileId"));
    if (!profileId.success) {
      return context.json({ error: "Invalid profile" }, 400);
    }
    const result = await callerLibrary(context).changeProfile(profileId.data, {
      type: "delete",
    });
    return result.ok ? context.body(null, 204) : failureResponse(result);
  },
);

management.get("/library/artist-merge-preview", requireScope("library:read"), async (context) => {
  const result = await callerLibrary(context).previewArtistMerge(
    libraryCaller(context),
    context.req.query("sourceArtistId") ?? null,
    context.req.query("targetArtistId") ?? null,
  );
  return result.ok ? context.json(result.data) : failureResponse(result);
});

management.post(
  "/library/commands",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const user = context.var.principal.user;
    const parsed = LibraryCommandEnvelopeSchema.safeParse(await context.req.json());
    if (!parsed.success) {
      return context.json({ error: z.treeifyError(parsed.error) }, 400);
    }
    if (parsed.data.userId !== user.id) {
      return context.json({ error: "owner mismatch" }, 403);
    }
    const result = await callerLibrary(context).execute(libraryCaller(context), parsed.data);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: LibraryCommandReceiptSchema.parse(result.data),
    });
  },
);

management.get("/library/trash", requireScope("library:read"), async (context) => {
  const result = await callerLibrary(context).trash(libraryCaller(context));
  return result.ok
    ? context.json({ ok: true, data: TrashListSchema.parse(result.data) })
    : failureResponse(result);
});

management.post(
  "/library/trash/:trashId/restore",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const result = await callerLibrary(context).restoreTrash(
      libraryCaller(context),
      context.req.param("trashId"),
    );
    return result.ok
      ? context.json({ ok: true, data: TrashRestoreResultSchema.parse(result.data) })
      : failureResponse(result);
  },
);

/** A short-lived link to a ZIP of the originals a deletion in the trash still holds. */
management.post(
  "/library/trash/:trashId/originals",
  requireScope("library:read"),
  limitSigning,
  async (context) => {
    const caller = libraryCaller(context);
    const trashId = context.req.param("trashId");
    const planned = await callerLibrary(context).trashOriginals(caller, trashId);
    return planned.ok
      ? archiveLink(context, caller, { trashId }, planned.data)
      : failureResponse(planned);
  },
);

management.delete(
  "/library/trash/:trashId",
  requireScope("library:purge"),
  requireOwnerView,
  async (context) => {
    const result = await callerLibrary(context).purgeTrash(
      libraryCaller(context),
      context.req.param("trashId"),
    );
    return result.ok
      ? context.json({ ok: true, data: TrashPurgeResultSchema.parse(result.data) })
      : failureResponse(result);
  },
);

management.delete(
  "/library/trash",
  requireScope("library:purge"),
  requireOwnerView,
  async (context) => {
    const result = await callerLibrary(context).purgeTrash(libraryCaller(context), null);
    return result.ok
      ? context.json({ ok: true, data: TrashPurgeResultSchema.parse(result.data) })
      : failureResponse(result);
  },
);

management.patch("/account", requireScope("account:write"), async (context) => {
  const user = context.var.principal.user;
  const parsed = AccountUpdateRequestSchema.safeParse(await context.req.json());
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
  return context.json({
    ok: true,
    data: {
      displayName,
      locale,
    },
  });
});

management.get("/account/sessions", requireScope("signins:read"), async (context) => {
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
  // The browser asking comes first, then the others by when they were last used.
  const sessions = rows.results.toSorted(currentSessionFirst(currentHash)).map((row) =>
    SessionSummarySchema.parse({
      id: row.id,
      createdAt: new Date(row.created_at).toISOString(),
      lastSeenAt: new Date(row.last_seen_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      userAgent: row.user_agent,
      current: row.token_hash === currentHash,
    }),
  );
  return context.json({
    ok: true,
    data: {
      sessions,
    },
  });
});

management.delete(
  "/account/sessions/:sessionId",
  requireScope("signins:write"),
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

management.get("/account/grants", requireScope("signins:read"), async (context) => {
  const { user, credential } = context.var.principal;
  const rows = await context.env.ACCOUNTS.prepare(listGrants)
    .bind(user.id, Date.now())
    .all<GrantRow>();
  const grants = rows.results.flatMap((row) => {
    const client = grantClient(row.client_id, row.client_name, context.env.APP_ORIGIN);
    if (!client) {
      return [];
    }
    return [
      GrantSummarySchema.parse({
        id: row.family_id,
        client,
        name: row.name,
        scopes: row.scope.split(" ").filter((scope) => scope && scope !== "offline_access"),
        createdAt: new Date(row.created_at).toISOString(),
        lastUsedAt: new Date(row.last_used_at).toISOString(),
        expiresAt: new Date(row.expires_at).toISOString(),
        current: credential === `grant:${row.family_id}`,
      }),
    ];
  });
  return context.json({ ok: true, data: { grants } });
});

management.patch("/account/grants/:grantId", requireScope("signins:write"), async (context) => {
  const parsed = GrantRenameRequestSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: z.treeifyError(parsed.error) }, 400);
  }
  const result = await context.env.ACCOUNTS.prepare(renameGrant)
    .bind(parsed.data.name, context.req.param("grantId"), context.var.principal.user.id)
    .run();
  if (result.meta.changes !== 1) {
    return context.json({ error: "grant not found" }, 404);
  }
  return context.json({
    ok: true,
    data: {
      name: parsed.data.name,
    },
  });
});

management.delete("/account/grants/:grantId", requireScope("signins:write"), async (context) => {
  const { user, credential } = context.var.principal;
  const grantId = context.req.param("grantId");
  const grant = await context.env.ACCOUNTS.prepare(findGrant)
    .bind(grantId, user.id)
    .first<{ family_id: string }>();
  if (!grant) {
    return context.json({ error: "grant not found" }, 404);
  }
  await revokeFamily(context.env, grant.family_id);
  return context.json({
    ok: true,
    data: GrantRevokeResultSchema.parse({
      revokedCurrent: credential === `grant:${grantId}`,
    }),
  });
});

management.get("/account/passkeys", requireScope("signins:read"), async (context) => {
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
  return context.json({
    ok: true,
    data: { passkeys },
  });
});

management.patch(
  "/account/passkeys/:passkeyId",
  requireScope("passkeys:write"),
  async (context) => {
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
    return context.json({
      ok: true,
      data: { id: context.req.param("passkeyId"), ...parsed.data },
    });
  },
);

management.delete(
  "/account/passkeys/:passkeyId",
  requireScope("passkeys:write"),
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
  const { data } = await callerLibrary(context).usage();
  return context.json({
    ok: true,
    data: LibraryUsageSchema.parse(data),
  });
});

management.get("/library/repair", requireScope("library:read"), async (context) => {
  const { data } = await callerLibrary(context).repair(false, context.var.principal.user.id);
  return context.json({
    ok: true,
    data: RepairReportSchema.parse(data),
  });
});

management.post(
  "/library/repair",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const { data } = await callerLibrary(context).repair(true, context.var.principal.user.id);
    return context.json({
      ok: true,
      data: RepairReportSchema.parse(data),
    });
  },
);

management.post(
  "/library/reconcile/deletions",
  requireScope("library:write"),
  requireOwnerView,
  async (context) => {
    const { data } = await callerLibrary(context).reconcileDeletions();
    return context.json({
      ok: true,
      data: ObjectReconciliationReportSchema.parse(data),
    });
  },
);
