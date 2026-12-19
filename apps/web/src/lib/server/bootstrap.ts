import {
  GetSessionResponseSchema,
  LibrarySnapshotResponseSchema,
  ProfilesResponseSchema,
  decodeBase64UrlJson,
} from "@streamist/core";
import type { RequestEvent } from "@sveltejs/kit";

import { viewOfPage } from "#lib/library/page-view.ts";
import type { LibrarySnapshotData, ProfilesData, SessionData } from "#lib/library/route-data.ts";
import { scopeFromPath, unscopedPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

export type Bootstrap = {
  session: NonNullable<SessionData>;
  librarySnapshot: LibrarySnapshotData | null;
  profiles: ProfilesData | null;
};

async function fetchBootstrap(event: RequestEvent): Promise<Bootstrap | null> {
  // Remote queries may not read `event.url`; the server hook records the page instead.
  const pageUrl = event.locals.pageUrl ?? event.url;
  const scope = scopeFromPath(pageUrl.pathname);
  if (!scope) {
    return null;
  }
  const api = (path: string) => {
    const request = new Request(new URL(`${scope.prefix}/api${path}`, pageUrl), {
      headers: event.request.headers,
    });
    return proxyApiRequest(request, new URL(request.url));
  };
  // The profiles are read alongside, so that the first render already shows the profile switcher.
  const [response, profilesResponse] = await Promise.all([
    // A large library answers with what this page shows; the browser reads the rest.
    api(`/bootstrap?view=${viewOfPage(unscopedPath(pageUrl.pathname) ?? pageUrl.pathname)}`),
    api("/manage/profiles").catch(() => null),
  ]);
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
        profiles: await profilesFrom(profilesResponse),
      }
    : null;
}

async function profilesFrom(response: Response | null): Promise<ProfilesData | null> {
  if (!response?.ok) {
    return null;
  }
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
  const parsed = ProfilesResponseSchema.safeParse(body?.data);
  return parsed.success ? parsed.data : null;
}

/**
 * The page a request belongs to. A remote query request names only its endpoint, so its page is
 * the same-origin referrer, which names the native account and profile in its path. The Web serves
 * one account per origin, so there the referrer never changes the answer.
 */
export function pageUrlOf(event: RequestEvent): URL {
  if (!event.isRemoteRequest) {
    return event.url;
  }
  const referrer = event.request.headers.get("referer");
  if (!referrer) {
    return event.url;
  }
  try {
    const url = new URL(referrer);
    return url.origin === event.url.origin ? url : event.url;
  } catch {
    return event.url;
  }
}

/**
 * The signed-in session and its library snapshot, read once per request. The page guard in the
 * server hook and the remote functions that render the page share the same API round trip.
 */
export function bootstrapFor(event: RequestEvent): Promise<Bootstrap | null> {
  return (event.locals.bootstrap ??= fetchBootstrap(event));
}
