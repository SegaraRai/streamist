import type { RouteId } from "$app/types";
import {
  BootstrapResponseSchema,
  EntityRedirectResponseSchema,
  type EntityRedirectType,
} from "@streamist/core/api";
import type { PlaybackSummary, PlayerView } from "@streamist/core/playback";
import type { RequestEvent } from "@sveltejs/kit";

import { collectionPath, type CollectionSubpage } from "#lib/library/collection-ref.ts";
import type { LibrarySnapshotData, ProfilesData, SessionData } from "#lib/library/route-data.ts";
import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

/** The pages of an album or an artist, which another one may have been merged into. */
const REDIRECTABLE_PAGES: Partial<
  Record<
    RouteId,
    {
      entityType: EntityRedirectType;
      suffix: CollectionSubpage;
    }
  >
> = {
  "/(app)/albums/[id]": {
    entityType: "album",
    suffix: "",
  },
  "/(app)/albums/[id]/files": {
    entityType: "album",
    suffix: "/files",
  },
  "/(app)/artists/[id]": {
    entityType: "artist",
    suffix: "",
  },
  "/(app)/artists/[id]/images": {
    entityType: "artist",
    suffix: "/images",
  },
};

export type Bootstrap = {
  session: NonNullable<SessionData>;
  playback?: PlaybackSummary | null | undefined;
  player?: PlayerView | null | undefined;
  librarySnapshot: LibrarySnapshotData | null;
  profiles: ProfilesData | null;
};

async function fetchBootstrap(event: RequestEvent): Promise<Bootstrap | null> {
  // Remote queries may not read `event.url` or `event.route`; the server hook records the page.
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
  let response = await api(`/bootstrap?${event.locals.bootstrapQuery ?? "view=none"}`);
  if (response.status === 400) {
    // A server older than this app does not know the view; the page then loads the library itself.
    response = await api("/bootstrap?view=none");
  }
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Session request failed (${String(response.status)})`);
  }
  const body: unknown = await response.json();
  const result = BootstrapResponseSchema.parse(body);
  if (!result.ok) {
    return null;
  }
  const { session, profiles, playback, player, library } = result.data;
  return {
    session,
    profiles,
    playback,
    player,
    librarySnapshot: {
      ...library,
      profileId: profiles.activeProfileId,
    },
  };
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

/**
 * Resolves a merged album or artist URL on the server when the requested ID is absent from the
 * bootstrap snapshot. Returns the new scoped path (with query string) or `null`.
 */
export async function resolveCollectionRedirect(
  event: RequestEvent,
  bootstrap: Bootstrap,
): Promise<string | null> {
  const scope = scopeFromPath(event.url.pathname);
  if (!scope) {
    return null;
  }
  const page = REDIRECTABLE_PAGES[event.route.id as RouteId];
  const entityId = event.params.id;
  if (!page || !entityId) {
    return null;
  }
  const { entityType, suffix } = page;
  const present = bootstrap.librarySnapshot?.entities.some(
    (entity) => entity.entityType === entityType && entity.id === entityId,
  );
  if (present) {
    return null;
  }
  const request = new Request(
    new URL(
      `${scope.prefix}/api/library/redirects/${entityType}/${encodeURIComponent(entityId)}`,
      event.url,
    ),
    { headers: event.request.headers },
  );
  const response = await proxyApiRequest(request, new URL(request.url)).catch(() => null);
  if (!response?.ok) {
    return null;
  }
  const parsed = EntityRedirectResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success || !parsed.data.ok || !parsed.data.data.targetId) {
    return null;
  }
  const targetId = parsed.data.data.targetId;
  return `${scope.prefix}${collectionPath(
    {
      kind: entityType,
      id: targetId,
    },
    suffix,
  )}${event.url.search}`;
}
