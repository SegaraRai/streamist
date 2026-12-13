import { dev } from "$app/env";
import {
  GetSessionResponseSchema,
  LibrarySnapshotResponseSchema,
  UserIdSchema,
  decodeBase64UrlJson,
} from "@streamist/core";
import type { RequestEvent } from "@sveltejs/kit";

import type { LibrarySnapshotData, SessionData } from "#lib/library/route-data.ts";
import type { FixtureProfileId } from "#lib/profiles/fixtures.ts";
import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

export type Bootstrap = {
  session: NonNullable<SessionData>;
  librarySnapshot: LibrarySnapshotData | null;
  fixtureProfile: FixtureProfileId | null;
};

function fixtureSession(): NonNullable<SessionData> {
  const now = new Date(0).toISOString();
  return {
    user: {
      id: UserIdSchema.parse("0198f4ec-7bb9-7000-8000-000000000001"),
      username: "preview",
      displayName: "Local preview",
      locale: "ja-JP",
      closedAt: null,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    },
    revision: 0,
  };
}

async function fixtureBootstrap(event: RequestEvent): Promise<Bootstrap> {
  const candidate = event.cookies.get("streamist_fixture_profile");
  const fixtureProfile: FixtureProfileId =
    candidate === "empty" || candidate === "large" || candidate === "standard"
      ? candidate
      : "standard";
  const { fixtureImageEntities, fixtureLibraryFor } = await import("#fixtures");
  return {
    session: fixtureSession(),
    librarySnapshot: {
      entities: fixtureImageEntities(fixtureLibraryFor(fixtureProfile)),
      revision: 0,
    },
    fixtureProfile,
  };
}

async function fetchBootstrap(event: RequestEvent): Promise<Bootstrap | null> {
  if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
    return fixtureBootstrap(event);
  }
  // Remote functions see the URL of the page that called them, so this names the page's scope.
  const scope = scopeFromPath(event.url.pathname);
  if (!scope) {
    return null;
  }
  const request = new Request(new URL(`${scope.prefix}/api/bootstrap`, event.url), {
    headers: event.request.headers,
  });
  const response = await proxyApiRequest(request, new URL(request.url), event.platform?.env);
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Session request failed (${String(response.status)})`);
  }
  const encodedSession = response.headers.get("x-streamist-session");
  if (!encodedSession) {
    throw new Error("Bootstrap response did not include the session");
  }
  const session = GetSessionResponseSchema.parse({
    ok: true,
    data: decodeBase64UrlJson(encodedSession),
  });
  const snapshot = LibrarySnapshotResponseSchema.parse(await response.json());
  return session.ok && snapshot.ok
    ? {
        session: session.data,
        librarySnapshot: {
          ...snapshot.data,
          profileId: response.headers.get("x-streamist-profile-id"),
        },
        fixtureProfile: null,
      }
    : null;
}

/**
 * The signed-in session and its library snapshot, read once per request. The page guard in the
 * server hook and the remote functions that render the page share the same API round trip.
 */
export function bootstrapFor(event: RequestEvent): Promise<Bootstrap | null> {
  return (event.locals.bootstrap ??= fetchBootstrap(event));
}
