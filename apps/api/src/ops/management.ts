import {
  AccountUpdateRequestSchema,
  GrantRenameRequestSchema,
  GrantRevokeResultSchema,
  GrantScopesRequestSchema,
  GrantSummarySchema,
  PasskeyRenameRequestSchema,
  PasskeySummarySchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "@streamist/core/account";
import {
  GuideListSchema,
  LibraryPolicySchema,
  LibraryPolicyUpdateRequestSchema,
} from "@streamist/core/guidance";
import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileSaveRequestSchema,
  LibraryProfileUpdateRequestSchema,
  ProfileIdSchema,
  VisibilityPreviewRequestSchema,
} from "@streamist/core/library";
import {
  AUTO_LOCALE,
  acceptedLanguages,
  localeSetting,
  resolveLocale,
} from "@streamist/core/locale";
import {
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  RepairReportSchema,
  TrashListSchema,
  TrashPurgeResultSchema,
  TrashRestoreResultSchema,
} from "@streamist/core/maintenance";
import {
  AlbumMergeCommandSchema,
  AlbumMergePreviewSchema,
  ArtistSplitPreviewSchema,
  ArtistSplitRequestSchema,
  ArtistMergeCommandSchema,
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
  TrackBatchPreviewSchema,
  TrackBatchUpdateCommandSchema,
} from "@streamist/core/management";
import { MutationIdSchema } from "@streamist/core/primitives";
import { USER_AGENT_MAX_LENGTH } from "@streamist/core/text";
import { Hono } from "hono";
import { z } from "zod";

import deletePasskey from "../accounts-db/ops/delete-passkey.sql";
import deleteUserSession from "../accounts-db/ops/delete-user-session.sql";
import findGrant from "../accounts-db/ops/find-grant.sql";
import listGrants from "../accounts-db/ops/list-grants.sql";
import listUserPasskeys from "../accounts-db/ops/list-user-passkeys.sql";
import listUserSessions from "../accounts-db/ops/list-user-sessions.sql";
import renameGrant from "../accounts-db/ops/rename-grant.sql";
import renamePasskey from "../accounts-db/ops/rename-passkey.sql";
import updateUserAccount from "../accounts-db/ops/update-user-account.sql";
import { announcesAccount, closeConnections } from "../auth/announce.ts";
import { instance } from "../auth/members.ts";
import { changeGrantScope, grantClient, optionalScopes, revokeGrant } from "../auth/oauth.ts";
import {
  authenticate,
  defineAppHandler,
  optionalJsonBody,
  orNotFound,
  requireScope,
  type AppEnv,
} from "../auth/principal.ts";
import { OFFLINE_ACCESS } from "../auth/scopes.ts";
import {
  currentGrantFirst,
  currentSessionFirst,
  isCurrentGrant,
  isCurrentSession,
  sessionCredential,
} from "../auth/signin-order.ts";
import { callerLibrary, libraryCaller, requireOwnerView } from "../library/caller.ts";
import { GUIDES, renderGuide } from "../library/guides.ts";
import { profileCookie } from "../library/profile-cookie.ts";
import { failureResponse, resultResponse } from "../library/result.ts";
import { archiveLink } from "../media/routes.ts";
import { jsonError } from "../utils.ts";
import { limitSigning } from "./rate-limit.ts";

const ActiveProfileRequestSchema = z.object({
  profileId: ProfileIdSchema,
});

const profileParam = orNotFound(
  z.object({
    profileId: ProfileIdSchema,
  }),
);

/** Query schema for artist merge previews; unrecognized `preserveCreditedAs` values fall back to default. */
const ArtistMergePreviewRequestSchema = z
  .object({
    sourceArtistId: z.string(),
    targetArtistId: z.string(),
    preserveCreditedAs: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional()
      .catch(undefined),
  })
  .transform((merge) => ({
    type: "artist.merge" as const,
    ...merge,
  }))
  .pipe(ArtistMergeCommandSchema);

const AlbumMergePreviewRequestSchema = z
  .object({
    sourceAlbumId: z.string(),
    targetAlbumId: z.string(),
  })
  .transform((merge) => ({
    type: "album.merge" as const,
    ...merge,
  }))
  .pipe(AlbumMergeCommandSchema);

const RepairRequestSchema = z.object({
  /** Execution target for re-encoding outdated media. */
  transcode: z.enum(["cloud", "local"]).default("cloud"),
});

/** Trash entry IDs match the mutation ID of the delete command that created them. */
const trashParam = orNotFound(
  z.object({
    trashId: MutationIdSchema,
  }),
);

const sessionParam = orNotFound(
  z.object({
    sessionId: z.uuid(),
  }),
);

// Grant IDs are hashes and passkey IDs are authenticator-generated, so their formats are not constrained.
const GrantParamSchema = z.object({
  grantId: z.string().min(1),
});

const PasskeyParamSchema = z.object({
  passkeyId: z.string().min(1),
});

export const management = new Hono<AppEnv>();

management.use("*", authenticate);

// Changes of the library itself are announced by the library. Previews and choosing the profile of
// this browser change nothing for other devices.
management.post("/profiles", announcesAccount);

management.on(
  ["PUT", "PATCH", "DELETE"],
  // A wildcard covers the path before it too.
  ["/profiles/*", "/library/policy", "/library/trash/*", "/account/*"],
  announcesAccount,
);

management.route("/instance", instance);

management.get("/profiles", requireScope("library:read"), async (context) =>
  resultResponse(await callerLibrary(context).profiles(libraryCaller(context))),
);

management.post(
  "/profiles",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ json: LibraryProfileCreateRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).createProfile(libraryCaller(context), json), 201),
  ),
);

management.post(
  "/profiles/active",
  requireScope("library:read"),
  defineAppHandler({ json: ActiveProfileRequestSchema })(async (context, { json }) => {
    const { profileId } = json;
    const { data } = await callerLibrary(context).profiles({
      ...libraryCaller(context),
      profileId: null,
    });
    if (!data.profiles.some(({ id }) => id === profileId)) {
      return context.json({ error: "Profile not found" }, 404);
    }
    context.header("set-cookie", profileCookie(profileId, context.env.STAGE !== "local"));
    return context.json({
      ok: true,
      data: {
        activeProfileId: profileId,
      },
    });
  }),
);

management.post(
  "/profiles/visibility-preview",
  requireScope("library:read"),
  requireOwnerView,
  defineAppHandler({ json: VisibilityPreviewRequestSchema })(async (context, { json }) =>
    callerLibrary(context).visibilityPreview(libraryCaller(context), json),
  ),
);

management.get(
  "/profiles/:profileId/rules",
  requireScope("library:read"),
  defineAppHandler({ param: profileParam })(async (context, { param }) =>
    resultResponse(
      await callerLibrary(context).changeProfile(param.profileId, {
        type: "rules",
      }),
    ),
  ),
);

management.put(
  "/profiles/:profileId/rules",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({
    param: profileParam,
    json: LibraryProfileRulesReplaceRequestSchema,
  })(async (context, { param, json }) =>
    resultResponse(
      await callerLibrary(context).changeProfile(param.profileId, {
        type: "replaceRules",
        body: json,
      }),
    ),
  ),
);

management.put(
  "/profiles/:profileId",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({
    param: profileParam,
    json: LibraryProfileSaveRequestSchema,
  })(async (context, { param, json }) =>
    resultResponse(
      await callerLibrary(context).changeProfile(param.profileId, {
        type: "save",
        body: json,
      }),
    ),
  ),
);

management.patch(
  "/profiles/:profileId",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({
    param: profileParam,
    json: LibraryProfileUpdateRequestSchema,
  })(async (context, { param, json }) =>
    resultResponse(
      await callerLibrary(context).changeProfile(param.profileId, {
        type: "update",
        body: json,
      }),
    ),
  ),
);

management.delete(
  "/profiles/:profileId",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ param: profileParam })(async (context, { param }) => {
    const result = await callerLibrary(context).changeProfile(param.profileId, {
      type: "delete",
    });
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.body(null, 204);
  }),
);

// The policy may name what a managed profile hides, so it is part of the owner's view only.

management.get("/library/policy", requireScope("library:read"), requireOwnerView, async (context) =>
  context.json({
    ok: true,
    data: LibraryPolicySchema.parse(await callerLibrary(context).policy()),
  }),
);

management.put(
  "/library/policy",
  requireScope("policy:write"),
  requireOwnerView,
  defineAppHandler({ json: LibraryPolicyUpdateRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).savePolicy(json)),
  ),
);

management.get("/guides", requireScope("library:read"), (context) =>
  context.json({
    ok: true,
    data: GuideListSchema.parse({
      guides: GUIDES,
    }),
  }),
);

management.get("/guides/:id", requireScope("library:read"), (context) => {
  const guide = GUIDES.find(({ id }) => id === context.req.param("id"));
  if (!guide) {
    return jsonError("Guide not found", 404);
  }
  return context.json({
    ok: true,
    data: renderGuide(guide, {
      scopes: context.var.principal.scopes,
      origin: context.env.APP_ORIGIN,
    }),
  });
});

// Previews inspect the full library and prepare mutations, so managed profiles are not allowed.

management.get(
  "/library/artist-merge-preview",
  requireScope("library:read"),
  requireOwnerView,
  defineAppHandler({ query: ArtistMergePreviewRequestSchema })(async (context, { query }) => {
    const result = await callerLibrary(context).previewArtistMerge(libraryCaller(context), query);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json(result.data);
  }),
);

management.get(
  "/library/album-merge-preview",
  requireScope("library:read"),
  requireOwnerView,
  defineAppHandler({ query: AlbumMergePreviewRequestSchema })(async (context, { query }) => {
    const result = await callerLibrary(context).previewAlbumMerge(libraryCaller(context), query);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: AlbumMergePreviewSchema.parse(result.data),
    });
  }),
);

management.post(
  "/library/artist-split-preview",
  requireScope("library:read"),
  requireOwnerView,
  defineAppHandler({ json: ArtistSplitRequestSchema })(async (context, { json }) => {
    const result = await callerLibrary(context).previewArtistSplit(libraryCaller(context), {
      ...json,
      type: "artist.split",
    });
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: ArtistSplitPreviewSchema.parse(result.data),
    });
  }),
);

// Uses POST because track ID lists can exceed URL length limits.
management.post(
  "/library/track-batch-preview",
  requireScope("library:read"),
  requireOwnerView,
  defineAppHandler({ json: TrackBatchUpdateCommandSchema.omit({ type: true }) })(
    async (context, { json }) => {
      const result = await callerLibrary(context).previewTrackBatch(libraryCaller(context), {
        ...json,
        type: "track.batchUpdate",
      });
      if (!result.ok) {
        return failureResponse(result);
      }
      return context.json({
        ok: true,
        data: TrackBatchPreviewSchema.parse(result.data),
      });
    },
  ),
);

management.post(
  "/library/commands",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ json: LibraryCommandEnvelopeSchema })(async (context, { json }) => {
    const user = context.var.principal.user;
    if (json.userId !== user.id) {
      return context.json({ error: "owner mismatch" }, 403);
    }
    const result = await callerLibrary(context).execute(libraryCaller(context), json);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: LibraryCommandReceiptSchema.parse(result.data),
    });
  }),
);

management.get("/library/trash", requireScope("library:read"), async (context) => {
  const result = await callerLibrary(context).trash(libraryCaller(context));
  if (!result.ok) {
    return failureResponse(result);
  }
  return context.json({
    ok: true,
    data: TrashListSchema.parse(result.data),
  });
});

management.post(
  "/library/trash/:trashId/restore",
  requireScope("library:write"),
  requireOwnerView,
  defineAppHandler({ param: trashParam })(async (context, { param }) => {
    const result = await callerLibrary(context).restoreTrash(libraryCaller(context), param.trashId);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: TrashRestoreResultSchema.parse(result.data),
    });
  }),
);

/** Creates a short-lived ZIP download link for original files retained in a trash entry. */
management.post(
  "/library/trash/:trashId/originals",
  requireScope("library:read"),
  limitSigning,
  defineAppHandler({ param: trashParam })(async (context, { param }) => {
    const caller = libraryCaller(context);
    const { trashId } = param;
    const planned = await callerLibrary(context).trashOriginals(caller, trashId);
    if (!planned.ok) {
      return failureResponse(planned);
    }
    return archiveLink(context, caller, { trashId }, planned.data);
  }),
);

management.delete(
  "/library/trash/:trashId",
  requireScope("library:purge"),
  requireOwnerView,
  defineAppHandler({ param: trashParam })(async (context, { param }) => {
    const result = await callerLibrary(context).purgeTrash(libraryCaller(context), param.trashId);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: TrashPurgeResultSchema.parse(result.data),
    });
  }),
);

management.delete(
  "/library/trash",
  requireScope("library:purge"),
  requireOwnerView,
  async (context) => {
    const result = await callerLibrary(context).purgeTrash(libraryCaller(context), null);
    if (!result.ok) {
      return failureResponse(result);
    }
    return context.json({
      ok: true,
      data: TrashPurgeResultSchema.parse(result.data),
    });
  },
);

management.patch(
  "/account",
  requireScope("account:write"),
  defineAppHandler({ json: AccountUpdateRequestSchema })(async (context, { json }) => {
    const user = context.var.principal.user;
    const displayName = json.displayName ?? user.displayName;
    const setting = localeSetting(json.locale ?? user.locale) ?? AUTO_LOCALE;
    await updateUserAccount.run(context.env.ACCOUNTS, {
      displayName,
      locale: setting,
      updatedAt: Date.now(),
      userId: user.id,
    });
    return context.json({
      ok: true,
      data: {
        displayName,
        locale: resolveLocale(setting, acceptedLanguages(context.req.header("accept-language"))),
        localeSetting: setting,
      },
    });
  }),
);

management.get("/account/sessions", requireScope("signins:read"), async (context) => {
  const { user, credential } = context.var.principal;
  const rows = await listUserSessions.run(context.env.ACCOUNTS, {
    userId: user.id,
    now: Date.now(),
  });
  // Place the current browser session first, followed by other sessions by most recent activity.
  const sessions = rows.toSorted(currentSessionFirst(credential)).map((row) =>
    SessionSummarySchema.parse({
      id: row.id,
      createdAt: new Date(row.created_at).toISOString(),
      lastSeenAt: new Date(row.last_seen_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      // Truncate legacy user-agent strings stored before the length cap was enforced.
      userAgent: row.user_agent?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
      current: isCurrentSession(row, credential),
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
  defineAppHandler({ param: sessionParam })(async (context, { param }) => {
    const { user, credential } = context.var.principal;
    const session = await deleteUserSession.run(context.env.ACCOUNTS, {
      sessionId: param.sessionId,
      userId: user.id,
    });
    if (!session) {
      return context.json({ error: "session not found" }, 404);
    }
    closeConnections(context, user.id, sessionCredential(session.id));
    return context.json({
      ok: true,
      data: SessionRevokeResultSchema.parse({
        revokedCurrent: isCurrentSession(session, credential),
      }),
    });
  }),
);

/** Formats a grant's scopes for the Settings UI (excluding `offline_access`). */
const grantScopes = (scope: string) =>
  scope.split(" ").filter((value) => value && value !== OFFLINE_ACCESS);

management.get("/account/grants", requireScope("signins:read"), async (context) => {
  const { user, credential, scopes } = context.var.principal;
  const rows = await listGrants.run(context.env.ACCOUNTS, {
    userId: user.id,
    now: Date.now(),
  });
  // Place the calling app first: others may have renewed their tokens more recently.
  const grants = rows.toSorted(currentGrantFirst(credential)).flatMap((row) => {
    const client = grantClient(row.client_id, row.client_name, context.env.APP_ORIGIN);
    if (!client) {
      return [];
    }
    const optional = scopes.has("grants:write")
      ? optionalScopes(row.client_id, user.owner, context.env.APP_ORIGIN)
      : [];
    return [
      GrantSummarySchema.parse({
        id: row.id,
        client,
        name: row.name,
        scopes: grantScopes(row.scope),
        ...(optional.length ? { optionalScopes: optional } : {}),
        createdAt: new Date(row.created_at).toISOString(),
        lastUsedAt: new Date(row.last_used_at).toISOString(),
        expiresAt: new Date(row.expires_at).toISOString(),
        current: isCurrentGrant(row, credential),
      }),
    ];
  });
  return context.json({
    ok: true,
    data: {
      grants,
    },
  });
});

management.patch(
  "/account/grants/:grantId",
  requireScope("signins:write"),
  defineAppHandler({
    param: GrantParamSchema,
    json: GrantRenameRequestSchema,
  })(async (context, { param, json }) => {
    const renamed = await renameGrant.run(context.env.ACCOUNTS, {
      name: json.name,
      grantId: param.grantId,
      userId: context.var.principal.user.id,
    });
    if (!renamed) {
      return context.json({ error: "grant not found" }, 404);
    }
    return context.json({
      ok: true,
      data: {
        name: json.name,
      },
    });
  }),
);

management.put(
  "/account/grants/:grantId/scopes",
  requireScope("grants:write"),
  defineAppHandler({
    param: GrantParamSchema,
    json: GrantScopesRequestSchema,
  })(async (context, { param, json }) => {
    const { user } = context.var.principal;
    const grant = await findGrant.run(context.env.ACCOUNTS, {
      grantId: param.grantId,
      userId: user.id,
    });
    if (!grant) {
      return context.json({ error: "grant not found" }, 404);
    }
    if (!optionalScopes(grant.client_id, user.owner, context.env.APP_ORIGIN).length) {
      return context.json({ error: "This app requires all of its permissions" }, 400);
    }
    const scope = await changeGrantScope(
      context.env,
      {
        grantId: grant.id,
        clientId: grant.client_id,
        userId: user.id,
        owner: user.owner,
      },
      json.scopes,
    );
    if (!scope) {
      return context.json({ error: "grant not found" }, 404);
    }
    return context.json({
      ok: true,
      data: {
        scopes: grantScopes(scope),
      },
    });
  }),
);

management.delete(
  "/account/grants/:grantId",
  requireScope("signins:write"),
  defineAppHandler({ param: GrantParamSchema })(async (context, { param }) => {
    const { user, credential } = context.var.principal;
    const { grantId } = param;
    const grant = await findGrant.run(context.env.ACCOUNTS, {
      grantId,
      userId: user.id,
    });
    if (!grant) {
      return context.json({ error: "grant not found" }, 404);
    }
    await revokeGrant(context, grant.id, user.id);
    return context.json({
      ok: true,
      data: GrantRevokeResultSchema.parse({
        revokedCurrent: isCurrentGrant(grant, credential),
      }),
    });
  }),
);

management.get("/account/passkeys", requireScope("signins:read"), async (context) => {
  const user = context.var.principal.user;
  const rows = await listUserPasskeys.run(context.env.ACCOUNTS, {
    userId: user.id,
  });
  const passkeys = rows.map((row) =>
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
    data: {
      passkeys,
    },
  });
});

management.patch(
  "/account/passkeys/:passkeyId",
  requireScope("passkeys:write"),
  defineAppHandler({
    param: PasskeyParamSchema,
    json: PasskeyRenameRequestSchema,
  })(async (context, { param, json }) => {
    const user = context.var.principal.user;
    const renamed = await renamePasskey.run(context.env.ACCOUNTS, {
      name: json.name,
      passkeyId: param.passkeyId,
      userId: user.id,
    });
    if (!renamed) {
      return context.json({ error: "passkey not found" }, 404);
    }
    return context.json({
      ok: true,
      data: {
        id: param.passkeyId,
        ...json,
      },
    });
  }),
);

management.delete(
  "/account/passkeys/:passkeyId",
  requireScope("passkeys:write"),
  defineAppHandler({ param: PasskeyParamSchema })(async (context, { param }) => {
    const user = context.var.principal.user;
    const deleted = await deletePasskey.run(context.env.ACCOUNTS, {
      passkeyId: param.passkeyId,
      userId: user.id,
    });
    if (!deleted) {
      return context.json({ error: "passkey not found or is the final passkey" }, 409);
    }
    return context.body(null, 204);
  }),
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
  optionalJsonBody,
  defineAppHandler({ json: RepairRequestSchema })(async (context, { json }) => {
    const { data } = await callerLibrary(context).repair(
      true,
      context.var.principal.user.id,
      json.transcode,
    );
    return context.json({
      ok: true,
      data: RepairReportSchema.parse(data),
    });
  }),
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
