import { dev } from "$app/env";
import { getRequestEvent } from "$app/server";

import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

/**
 * Reads the API as the page being rendered, with its own credentials, for remote queries that
 * let a first render show what the browser would otherwise read after hydrating. Null where it
 * cannot: with fixtures, or outside an account's pages. A path answers null when it fails.
 */
export function pageApi(): ((path: string) => Promise<unknown>) | null {
  if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
    return null;
  }
  const event = getRequestEvent();
  // Remote queries may not read `event.url`; the server hook records the page instead.
  const pageUrl = event.locals.pageUrl ?? event.url;
  const scope = scopeFromPath(pageUrl.pathname);
  if (!scope) {
    return null;
  }
  return async (path) => {
    const request = new Request(new URL(`${scope.prefix}/api${path}`, pageUrl), {
      headers: event.request.headers,
    });
    const response = await proxyApiRequest(request, new URL(request.url));
    return response.ok ? ((await response.json()) as unknown) : null;
  };
}
