import type { RequestEvent } from "@sveltejs/kit";

/**
 * The origin that names the Tauri host's API forwarder for server-side JavaScript. It resolves
 * nowhere on the network: fetchlet routes it to the host in-process, and the host attaches the
 * access token that never enters JavaScript.
 */
const HOST_API_ORIGIN = "https://streamist.internal";

export async function proxyApiRequest(
  request: Request,
  url: URL,
  _platformEnv?: unknown,
): Promise<Response> {
  return fetch(new Request(new URL(`${url.pathname}${url.search}`, HOST_API_ORIGIN), request));
}

export async function platformResponse(_event: RequestEvent): Promise<Response | null> {
  return null;
}

// Registration, browser OAuth consent and the Android App Link return page belong to the Web
// origin only: they live in the (web) route group.
const WEB_ONLY_ROUTE_PREFIX = "/(public)/(web)/";

export function isRouteAvailable(routeId: string | null): boolean {
  return !routeId?.startsWith(WEB_ONLY_ROUTE_PREFIX);
}
