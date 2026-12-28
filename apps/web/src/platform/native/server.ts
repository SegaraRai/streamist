import { getRequestEvent } from "$app/server";
import { installMediaUrlResolver } from "@streamist/client/media";
import type { RequestEvent } from "@sveltejs/kit";

import { target } from "#platform/target";

import { resolveNativeMediaUrl } from "./media-url.ts";
import { scopeFromPath } from "./scope.ts";

/**
 * Internal origin for the Tauri host's in-process API forwarder during SSR. Not resolved over the
 * network: fetchlet routes requests to the host, which attaches the access token outside JavaScript.
 */
const HOST_API_ORIGIN = "https://streamist.internal";

// Registration and browser OAuth consent belong to the Web origin only: they live in the (web)
// route group.
const WEB_ONLY_ROUTE_PREFIX = "/(public)/(web)/";

/** Whether pages draw the title bar of their window. */
export const drawsTitleBar: boolean = target === "windows";

export async function proxyApiRequest(
  request: Request,
  url: URL,
  _platformEnv?: unknown,
): Promise<Response> {
  return fetch(new Request(new URL(`${url.pathname}${url.search}`, HOST_API_ORIGIN), request));
}

/** Returns the OS device name forwarded by the native host in the request headers. */
export function systemDeviceName(request: Request): string | null {
  const name = request.headers.get("x-streamist-device-name");
  return name ? decodeURIComponent(name) : null;
}

export async function platformResponse(_event: RequestEvent): Promise<Response | null> {
  return null;
}

export function isRouteAvailable(routeId: string | null): boolean {
  return !routeId?.startsWith(WEB_ONLY_ROUTE_PREFIX);
}

// Svelte preserves SSR image URLs during hydration, so resolve them to the native media protocol
// on the server. A single process serves all accounts, so read the scope prefix per request.
installMediaUrlResolver((source, purpose) => {
  const { locals, url } = getRequestEvent();
  const prefix = scopeFromPath((locals.pageUrl ?? url).pathname)?.prefix ?? "";
  return resolveNativeMediaUrl(source, purpose, prefix);
});
