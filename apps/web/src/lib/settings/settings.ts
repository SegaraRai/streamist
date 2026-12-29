import { msg } from "@lingui/core/macro";
import {
  GrantRenameRequestSchema,
  GrantRevokeResultSchema,
  GrantScopesRequestSchema,
  GrantSummarySchema,
  PasskeySummarySchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "@streamist/core/account";
import { VisibilityPreviewAnswerSchema } from "@streamist/core/api";
import {
  LibraryPolicySchema,
  type LibraryPolicy,
  type LibraryPolicyUpdateRequest,
} from "@streamist/core/guidance";
import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  ProfileSchema,
  ProfileVisibilityRuleSchema,
  ProfilesResponseSchema,
  VisibilityPreviewRequestSchema,
  type ProfileVisibilitySubjectType,
  type VisibilityPreviewRequest,
} from "@streamist/core/library";
import {
  LibraryUsageSchema,
  ObjectReconciliationReportSchema,
  RepairReportSchema,
  RepairStatusSchema,
} from "@streamist/core/maintenance";

import { requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";
import type { ProfilesData } from "#lib/library/route-data.ts";

export type { LibraryPolicy };
export type AccountGrant = ReturnType<typeof GrantSummarySchema.parse>;
export type AccountPasskey = ReturnType<typeof PasskeySummarySchema.parse>;
export type AccountSession = ReturnType<typeof SessionSummarySchema.parse>;
export type AccountUsage = ReturnType<typeof LibraryUsageSchema.parse>;
export type LibraryProfile = ReturnType<typeof ProfileSchema.parse>;
export type RepairReport = ReturnType<typeof RepairReportSchema.parse>;
export type RepairStatus = ReturnType<typeof RepairStatusSchema.parse>;
export type ObjectReconciliationReport = ReturnType<typeof ObjectReconciliationReportSchema.parse>;

export interface RepairIssueSummary {
  referenceIssues: number;
  unattachedFiles: number;
  unusedArtists: number;
  storageIssues: number;
  outdatedImages: number;
  outdatedMetadata: number;
  total: number;
}

/**
 * Counts remaining actionable issues in a repair report.
 * When `report.applied` is true, items already repaired or queued are excluded so only
 * unresolved findings stay highlighted.
 */
export function repairIssueSummary(report: RepairReport): RepairIssueSummary {
  const referenceIssues = report.applied
    ? report.danglingTrackAlbumIds + report.danglingTrackArtistIds
    : report.danglingPlaylistEntries +
      report.danglingImageOwners +
      report.danglingTrackAlbumIds +
      report.danglingTrackArtistIds +
      report.orphanVariants;
  const storageIssues = report.applied
    ? report.missingSourceObjects
    : report.terminalJobsMissingEntities +
      report.missingVariantObjects +
      report.missingSourceObjects +
      report.unreferencedArtifactObjects;
  const unattachedFiles = report.applied ? 0 : report.unattachedFiles;
  const unusedArtists = report.applied ? 0 : report.unusedArtists;
  const outdatedImages = report.applied
    ? Math.max(0, report.outdatedImages - report.queuedImageRefreshes)
    : report.outdatedImages;
  const outdatedMetadata = report.applied
    ? Math.max(0, report.outdatedMetadata - report.queuedMetadataBackfills)
    : report.outdatedMetadata;
  return {
    referenceIssues,
    unattachedFiles,
    unusedArtists,
    storageIssues,
    outdatedImages,
    outdatedMetadata,
    total:
      referenceIssues +
      unattachedFiles +
      unusedArtists +
      storageIssues +
      outdatedImages +
      outdatedMetadata,
  };
}

export function repairIssueCount(report: RepairReport): number {
  return repairIssueSummary(report).total;
}

// The generic describes the endpoint-specific payload validated by each public caller.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function data<T>(response: unknown): T {
  if (
    typeof response !== "object" ||
    response === null ||
    !("ok" in response) ||
    response.ok !== true ||
    !("data" in response)
  ) {
    throw new LocalizedError(msg`Invalid management API response`);
  }
  return response.data as T;
}

export async function getPolicy(client: ClientContext): Promise<LibraryPolicy> {
  return LibraryPolicySchema.parse(data(await requestJson(client, "/manage/library/policy")));
}

/** Saves the policy, failing with status 409 if it was saved elsewhere since `baseVersion`. */
export async function savePolicy(
  client: ClientContext,
  update: LibraryPolicyUpdateRequest,
): Promise<LibraryPolicy> {
  return LibraryPolicySchema.parse(
    data(
      await requestJson(client, "/manage/library/policy", {
        method: "PUT",
        body: JSON.stringify(update),
      }),
    ),
  );
}

export async function updateAccount(
  client: ClientContext,
  input: {
    displayName: string;
    locale: string;
  },
): Promise<{
  locale: string;
  localeSetting: string;
}> {
  const result = data<{ locale?: unknown; localeSetting?: unknown }>(
    await requestJson(client, "/manage/account", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  );
  if (typeof result.locale !== "string" || typeof result.localeSetting !== "string") {
    throw new LocalizedError(msg`Invalid management API response`);
  }
  return {
    locale: result.locale,
    localeSetting: result.localeSetting,
  };
}

export async function getProfiles(client: ClientContext): Promise<{
  profiles: LibraryProfile[];
  activeProfileId: string;
}> {
  try {
    const profiles = ProfilesResponseSchema.parse(
      data(await requestJson(client, "/manage/profiles")),
    );
    localStorage.setItem(client.key("streamist:profiles"), JSON.stringify(profiles));
    return profiles;
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
    const cached = savedProfiles(client);
    if (!cached) {
      throw error;
    }
    return cached;
  }
}

/** Returns the profiles as last read from the server, or null if they never were. */
export function savedProfiles(client: ClientContext): ProfilesData | null {
  const saved = localStorage.getItem(client.key("streamist:profiles"));
  return saved ? ProfilesResponseSchema.parse(JSON.parse(saved)) : null;
}

export async function createLibraryProfile(
  client: ClientContext,
  input: {
    name: string;
    defaultVisibility: "visible" | "hidden";
  },
): Promise<LibraryProfile> {
  const body = LibraryProfileCreateRequestSchema.parse(input);
  return ProfileSchema.parse(
    data(
      await requestJson(client, "/manage/profiles", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    ),
  );
}

export async function updateLibraryProfile(
  client: ClientContext,
  profileId: string,
  input: {
    name?: string;
    defaultVisibility?: "visible" | "hidden";
  },
): Promise<LibraryProfile> {
  const body = LibraryProfileUpdateRequestSchema.parse(input);
  return ProfileSchema.parse(
    data(
      await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    ),
  );
}

export async function deleteLibraryProfile(
  client: ClientContext,
  profileId: string,
): Promise<void> {
  await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}`, {
    method: "DELETE",
  });
}

/** Profile visibility rule in the editor's draft format. */
export interface EditedRule {
  subjectType: ProfileVisibilitySubjectType;
  subjectId: string;
  effect: "include" | "exclude";
}

export async function getProfileRules(client: ClientContext, profileId: string) {
  const body = data<{ rules: unknown[] }>(
    await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}/rules`),
  );
  return ProfileVisibilityRuleSchema.array().parse(body.rules);
}

export async function replaceProfileRules(
  client: ClientContext,
  profileId: string,
  rules: readonly EditedRule[],
): Promise<void> {
  const body = LibraryProfileRulesReplaceRequestSchema.parse({
    rules,
  });
  await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}/rules`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/** Previews profile visibility on the server using unsaved draft rules. */
export async function previewVisibility(
  client: ClientContext,
  request: Omit<VisibilityPreviewRequest, "rules"> & { rules: readonly EditedRule[] },
  signal: AbortSignal,
) {
  return VisibilityPreviewAnswerSchema.parse(
    data(
      await requestJson(client, "/manage/profiles/visibility-preview", {
        method: "POST",
        body: JSON.stringify(VisibilityPreviewRequestSchema.parse(request)),
        signal,
      }),
    ),
  );
}

export async function selectProfile(client: ClientContext, profileId: string): Promise<void> {
  await requestJson(client, "/manage/profiles/active", {
    method: "POST",
    body: JSON.stringify({ profileId }),
  });
}

export async function getSessions(client: ClientContext): Promise<AccountSession[]> {
  const body = data<{ sessions: unknown[] }>(await requestJson(client, "/manage/account/sessions"));
  return SessionSummarySchema.array().parse(body.sessions);
}

export async function revokeSession(client: ClientContext, id: string): Promise<boolean> {
  return SessionRevokeResultSchema.parse(
    data(
      await requestJson(client, `/manage/account/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    ),
  ).revokedCurrent;
}

export async function getGrants(client: ClientContext): Promise<AccountGrant[]> {
  const body = data<{ grants: unknown[] }>(await requestJson(client, "/manage/account/grants"));
  return GrantSummarySchema.array().parse(body.grants);
}

/** Renames a connected app grant, or resets to the client's default name when `name` is null. */
export async function renameGrant(
  client: ClientContext,
  id: string,
  name: string | null,
): Promise<void> {
  const body = GrantRenameRequestSchema.parse({
    name,
  });
  await requestJson(client, `/manage/account/grants/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

/** Replaces the optional scopes granted to a connected app and returns its full updated scope list. */
export async function updateGrantScopes(
  client: ClientContext,
  id: string,
  scopes: string[],
): Promise<string[]> {
  const body = GrantScopesRequestSchema.parse({
    scopes,
  });
  return GrantSummarySchema.pick({ scopes: true }).parse(
    data(
      await requestJson(client, `/manage/account/grants/${encodeURIComponent(id)}/scopes`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    ),
  ).scopes;
}

export async function revokeGrant(client: ClientContext, id: string): Promise<boolean> {
  return GrantRevokeResultSchema.parse(
    data(
      await requestJson(client, `/manage/account/grants/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    ),
  ).revokedCurrent;
}

export async function getPasskeys(client: ClientContext): Promise<AccountPasskey[]> {
  const body = data<{ passkeys: unknown[] }>(await requestJson(client, "/manage/account/passkeys"));
  return PasskeySummarySchema.array().parse(body.passkeys);
}

export async function renamePasskey(
  client: ClientContext,
  id: string,
  name: string,
): Promise<void> {
  await requestJson(client, `/manage/account/passkeys/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export async function deletePasskey(client: ClientContext, id: string): Promise<void> {
  await requestJson(client, `/manage/account/passkeys/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function getUsage(client: ClientContext): Promise<AccountUsage> {
  return LibraryUsageSchema.parse(data(await requestJson(client, "/manage/library/usage")));
}

export async function checkLibrary(client: ClientContext): Promise<RepairReport> {
  return RepairReportSchema.parse(data(await requestJson(client, "/manage/library/repair")));
}

export async function requestRepair(
  client: ClientContext,
  options?: {
    transcode?: "cloud" | "local";
  },
): Promise<RepairReport> {
  return RepairReportSchema.parse(
    data(
      await requestJson(client, "/manage/library/repair", {
        method: "POST",
        ...(options
          ? {
              headers: {
                "content-type": "application/json",
              },
              body: JSON.stringify(options),
            }
          : {}),
      }),
    ),
  );
}

export async function reconcileDeletions(
  client: ClientContext,
): Promise<ObjectReconciliationReport> {
  return ObjectReconciliationReportSchema.parse(
    data(
      await requestJson(client, "/manage/library/reconcile/deletions", {
        method: "POST",
      }),
    ),
  );
}
