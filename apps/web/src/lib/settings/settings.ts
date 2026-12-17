import { msg } from "@lingui/core/macro";
import {
  GrantRenameRequestSchema,
  GrantRevokeResultSchema,
  GrantSummarySchema,
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  LibraryUsageSchema,
  PasskeySummarySchema,
  ProfileSchema,
  ProfileVisibilityRuleSchema,
  ProfilesResponseSchema,
  RepairReportSchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "@streamist/core";

import { fixturesEnabled, requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";

export type AccountGrant = ReturnType<typeof GrantSummarySchema.parse>;
export type AccountPasskey = ReturnType<typeof PasskeySummarySchema.parse>;
export type AccountSession = ReturnType<typeof SessionSummarySchema.parse>;
export type AccountUsage = ReturnType<typeof LibraryUsageSchema.parse>;
export type LibraryProfile = ReturnType<typeof ProfileSchema.parse>;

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

export async function updateAccount(
  client: ClientContext,
  input: {
    displayName: string;
    locale: string;
  },
): Promise<void> {
  await requestJson(client, "/manage/account", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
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
    const cached = localStorage.getItem(client.key("streamist:profiles"));
    if (!cached) {
      throw error;
    }
    return ProfilesResponseSchema.parse(JSON.parse(cached));
  }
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

export async function getProfileRules(client: ClientContext, profileId: string) {
  const body = data<{ rules: unknown[] }>(
    await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}/rules`),
  );
  return ProfileVisibilityRuleSchema.array().parse(body.rules);
}

export async function replaceProfileRules(
  client: ClientContext,
  profileId: string,
  rules: Array<{
    subjectType: "album" | "track" | "playlist" | "tag";
    subjectId: string;
    effect: "include" | "exclude";
  }>,
): Promise<void> {
  const body = LibraryProfileRulesReplaceRequestSchema.parse({ rules });
  await requestJson(client, `/manage/profiles/${encodeURIComponent(profileId)}/rules`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function selectProfile(client: ClientContext, profileId: string): Promise<void> {
  await requestJson(client, "/manage/profiles/active", {
    method: "POST",
    body: JSON.stringify({ profileId }),
  });
}

/** The account's lists of a fixture build, which the page changes in place. */
async function fixtureLists() {
  return (await import("#preview")).fixtureAccountLists();
}

export async function getSessions(client: ClientContext): Promise<AccountSession[]> {
  if (fixturesEnabled) {
    return [...(await fixtureLists()).sessions];
  }
  const body = data<{ sessions: unknown[] }>(await requestJson(client, "/manage/account/sessions"));
  return SessionSummarySchema.array().parse(body.sessions);
}

export async function revokeSession(client: ClientContext, id: string): Promise<boolean> {
  if (fixturesEnabled) {
    const lists = await fixtureLists();
    lists.sessions = lists.sessions.filter((session) => session.id !== id);
    return false;
  }
  return SessionRevokeResultSchema.parse(
    data(
      await requestJson(client, `/manage/account/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    ),
  ).revokedCurrent;
}

export async function getGrants(client: ClientContext): Promise<AccountGrant[]> {
  if (fixturesEnabled) {
    return [...(await fixtureLists()).grants];
  }
  const body = data<{ grants: unknown[] }>(await requestJson(client, "/manage/account/grants"));
  return GrantSummarySchema.array().parse(body.grants);
}

/** Names a connected app; null gives it back the client's own name. */
export async function renameGrant(
  client: ClientContext,
  id: string,
  name: string | null,
): Promise<void> {
  const body = GrantRenameRequestSchema.parse({ name });
  if (fixturesEnabled) {
    const lists = await fixtureLists();
    lists.grants = lists.grants.map((grant) => (grant.id === id ? { ...grant, ...body } : grant));
    return;
  }
  await requestJson(client, `/manage/account/grants/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function revokeGrant(client: ClientContext, id: string): Promise<boolean> {
  if (fixturesEnabled) {
    const lists = await fixtureLists();
    lists.grants = lists.grants.filter((grant) => grant.id !== id);
    return false;
  }
  return GrantRevokeResultSchema.parse(
    data(
      await requestJson(client, `/manage/account/grants/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    ),
  ).revokedCurrent;
}

export async function getPasskeys(client: ClientContext): Promise<AccountPasskey[]> {
  if (fixturesEnabled) {
    return [...(await fixtureLists()).passkeys];
  }
  const body = data<{ passkeys: unknown[] }>(await requestJson(client, "/manage/account/passkeys"));
  return PasskeySummarySchema.array().parse(body.passkeys);
}

export async function renamePasskey(
  client: ClientContext,
  id: string,
  name: string,
): Promise<void> {
  if (fixturesEnabled) {
    const lists = await fixtureLists();
    lists.passkeys = lists.passkeys.map((passkey) =>
      passkey.id === id ? { ...passkey, name } : passkey,
    );
    return;
  }
  await requestJson(client, `/manage/account/passkeys/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export async function deletePasskey(client: ClientContext, id: string): Promise<void> {
  if (fixturesEnabled) {
    const lists = await fixtureLists();
    lists.passkeys = lists.passkeys.filter((passkey) => passkey.id !== id);
    return;
  }
  await requestJson(client, `/manage/account/passkeys/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function getUsage(client: ClientContext): Promise<AccountUsage> {
  if (fixturesEnabled) {
    return (await fixtureLists()).usage;
  }
  return LibraryUsageSchema.parse(data(await requestJson(client, "/manage/library/usage")));
}

export async function requestRepair(
  client: ClientContext,
): Promise<ReturnType<typeof RepairReportSchema.parse>> {
  return RepairReportSchema.parse(
    data(
      await requestJson(client, "/manage/library/repair", {
        method: "POST",
      }),
    ),
  );
}
