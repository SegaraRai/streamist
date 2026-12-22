import { getRequestEvent } from "$app/server";

import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

/**
 * Asks the API Worker for `path` with the credentials of the page being rendered. Null outside an
 * account's pages.
 */
export async function pageRequest(path: string): Promise<Response | null> {
  const event = getRequestEvent();
  // Remote queries may not read `event.url`; the server hook records the page instead.
  const pageUrl = event.locals.pageUrl ?? event.url;
  const scope = scopeFromPath(pageUrl.pathname);
  if (!scope) {
    return null;
  }
  const request = new Request(new URL(`${scope.prefix}${path}`, pageUrl), {
    headers: event.request.headers,
  });
  return proxyApiRequest(request, new URL(request.url));
}

/**
 * Reads the API as the page being rendered, for remote queries that let a first render show what
 * the browser would otherwise read after hydrating. Null outside an account's pages. A path
 * answers null when it fails.
 */
export function pageApi(): ((path: string) => Promise<unknown>) | null {
  const event = getRequestEvent();
  if (!scopeFromPath((event.locals.pageUrl ?? event.url).pathname)) {
    return null;
  }
  return async (path) => {
    const response = await pageRequest(`/api${path}`);
    return response?.ok ? ((await response.json()) as unknown) : null;
  };
}
