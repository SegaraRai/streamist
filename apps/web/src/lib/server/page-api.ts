import { getRequestEvent } from "$app/server";

import { scopeFromPath } from "#platform/scope";
import { proxyApiRequest } from "#platform/server";

/**
 * Sends a GET (or JSON POST when `body` is provided) request to the API Worker using the current
 * page's credentials. Returns null outside scoped account routes.
 */
export async function pageRequest(path: string, body?: unknown): Promise<Response | null> {
  const event = getRequestEvent();
  // Remote queries cannot read `event.url`; use the URL captured by the server hook.
  const pageUrl = event.locals.pageUrl ?? event.url;
  const scope = scopeFromPath(pageUrl.pathname);
  if (!scope) {
    return null;
  }
  const headers = new Headers(event.request.headers);
  if (body !== undefined) {
    // Remove original request content-length since we are sending a new JSON payload.
    headers.delete("content-length");
    headers.set("content-type", "application/json");
  }
  const request = new Request(new URL(`${scope.prefix}${path}`, pageUrl), {
    headers,
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          body: JSON.stringify(body),
        }),
  });
  return proxyApiRequest(request, new URL(request.url));
}

/**
 * Returns a JSON GET helper bound to the current page's credentials for SSR remote queries, or
 * null outside scoped account routes. Individual failed requests resolve to null.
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
