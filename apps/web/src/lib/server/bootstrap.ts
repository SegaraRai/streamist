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

/** Routes for album and artist pages that support merge-redirect resolution. */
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
  // Remote queries cannot read `event.url` or `event.route`; use the URL captured by the server hook.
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
    // Fall back to `view=none` for older servers that reject unknown view names; the client will load the library.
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
 * Resolves the page URL associated with a request. For SvelteKit remote queries (whose `event.url`
 * points only to the RPC endpoint), uses the same-origin `Referer` header so native account and
 * profile path prefixes are preserved. Web origins serve a single account, so this is a no-op there.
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
 * Fetches and caches the signed-in session and library bootstrap snapshot per request so the
 * server hook auth guard and page remote queries share one API round trip.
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
