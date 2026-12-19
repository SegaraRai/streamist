import type { BackupStatus, Profile, PublicJobDetail, Session } from "@streamist/core";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { fixtureAccount, type FixtureAccount } from "../account.ts";
import { fixtureUuid } from "../entities.ts";
import { fixtureBackups, fixtureJobDetails, type FixtureProfileId } from "../profiles.ts";
import type { PreviewScenario } from "../scenarios.ts";

export const FIXTURE_EPOCH = "2026-07-31T12:00:00.000Z";

export interface FixtureProfileState {
  session: Session;
  profiles: Profile[];
  activeProfileId: Profile["id"];
  jobs: Map<string, PublicJobDetail>;
  backups: BackupStatus;
  revision: number;
}

export interface FixtureEnv {
  Variables: {
    profile: FixtureProfileId;
    scenario: PreviewScenario;
    state: FixtureProfileState;
    account: FixtureAccount;
  };
}

const profileStates = new Map<FixtureProfileId, FixtureProfileState>();

function createProfileState(profile: FixtureProfileId): FixtureProfileState {
  const userId = fixtureUuid("user", profile) as Session["user"]["id"];
  const ownerProfileId = fixtureUuid("profile", `${profile}:owner`) as Profile["id"];
  const ownerProfile: Profile = {
    id: ownerProfileId,
    name: "Owner",
    kind: "owner",
    defaultVisibility: "visible",
    policyRevision: 1,
    createdAt: FIXTURE_EPOCH,
    updatedAt: FIXTURE_EPOCH,
  };
  return {
    session: {
      user: {
        id: userId,
        username: "preview",
        displayName: "Local preview",
        locale: "ja-JP",
        closedAt: null,
        revision: 1,
        createdAt: FIXTURE_EPOCH,
        updatedAt: FIXTURE_EPOCH,
      },
      revision: 1,
      instanceOwner: false,
    },
    profiles: [ownerProfile],
    activeProfileId: ownerProfileId,
    jobs: new Map(
      Object.entries(fixtureJobDetails).map(([id, detail]) => [id, structuredClone(detail)]),
    ),
    backups: structuredClone(fixtureBackups),
    revision: 1,
  };
}

export function getFixtureProfileState(profile: FixtureProfileId): FixtureProfileState {
  let state = profileStates.get(profile);
  if (!state) {
    state = createProfileState(profile);
    profileStates.set(profile, state);
  }
  return state;
}

export function getFixtureAccountState(scenario: PreviewScenario): FixtureAccount {
  return fixtureAccount(scenario.account ?? "typical");
}

/** Resets all in-memory fixture mutations back to their initial state. */
export function resetFixtureStore(): void {
  profileStates.clear();
}

export function ok<T>(c: Context<FixtureEnv>, data: T, status: ContentfulStatusCode = 200) {
  return c.json(
    {
      ok: true,
      data,
    },
    status,
  );
}

export function fail(
  c: Context<FixtureEnv>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
) {
  return c.json(
    {
      ok: false,
      error: {
        code,
        message,
      },
    },
    status,
  );
}

export async function readJsonBody(c: Context<FixtureEnv>): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await c.req.json();
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
