import { getRequestEvent } from "$app/server";
import { installMediaUrlResolver } from "@streamist/client/media";
import type { RequestEvent } from "@sveltejs/kit";

import { resolveNativeMediaUrl } from "./media-url.ts";
import { scopeFromPath } from "./scope.ts";

/**
 * The origin that names the Tauri host's API forwarder for server-side JavaScript. It resolves
 * nowhere on the network: fetchlet routes it to the host in-process, and the host attaches the
 * access token that never enters JavaScript.
 */
const HOST_API_ORIGIN = "https://streamist.internal";

// Svelte keeps the image URLs of the rendered page when it takes over, so they must be the host's
// from the start. One process renders the pages of every account: each request has its own scope.
installMediaUrlResolver((source, purpose) => {
  const { locals, url } = getRequestEvent();
  const prefix = scopeFromPath((locals.pageUrl ?? url).pathname)?.prefix ?? "";
  return resolveNativeMediaUrl(source, purpose, prefix);
});

export async function proxyApiRequest(
  request: Request,
  url: URL,
  _platformEnv?: unknown,
): Promise<Response> {
  return fetch(new Request(new URL(`${url.pathname}${url.search}`, HOST_API_ORIGIN), request));
}

/** What the system of this device calls it, as the host says in every request of a page. */
export function systemDeviceName(request: Request): string | null {
  const name = request.headers.get("x-streamist-device-name");
  return name ? decodeURIComponent(name) : null;
}

/** Whether the page draws the title bar of its window, as the host says in every request of a page. */
export function drawsTitleBar(request: Request): boolean {
  return request.headers.has("x-streamist-title-bar");
}

export async function platformResponse(_event: RequestEvent): Promise<Response | null> {
  return null;
}

// Registration and browser OAuth consent belong to the Web origin only: they live in the (web)
// route group.
const WEB_ONLY_ROUTE_PREFIX = "/(public)/(web)/";

export function isRouteAvailable(routeId: string | null): boolean {
  return !routeId?.startsWith(WEB_ONLY_ROUTE_PREFIX);
}
