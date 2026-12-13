import { dev } from "$app/env";
import type { RequestEvent } from "@sveltejs/kit";

const DECODED_RESPONSE_HEADERS = ["content-encoding", "content-length", "transfer-encoding"];

/**
 * Forwards an API request to the API Worker. Cloudflare routes public API paths straight to the
 * API Worker; this path serves SSR requests and local development.
 */
export async function proxyApiRequest(
  request: Request,
  url: URL,
  platformEnv?: App.Platform["env"],
): Promise<Response> {
  const target = new URL(`${url.pathname}${url.search}`, "https://streamist-api.internal");
  const forwarded = new Request(target, request);

  if (platformEnv?.API) {
    return platformEnv.API.fetch(forwarded);
  }

  const apiOrigin =
    platformEnv?.API_ORIGIN ??
    (dev ? process.env.API_ORIGIN : undefined) ??
    "http://localhost:8787";
  const response = await fetch(
    new Request(new URL(`${url.pathname}${url.search}`, apiOrigin), request),
  );
  const headers = new Headers(response.headers);
  for (const header of DECODED_RESPONSE_HEADERS) {
    headers.delete(header);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Responses that only the Web Worker answers, before any page is resolved. */
export function platformResponse(event: RequestEvent): Response | null {
  if (event.url.pathname === "/.well-known/streamist-release") {
    return Response.json(
      {
        ok: true,
        service: "streamist-web",
        releaseId: event.platform?.env.WEB_RELEASE_ID ?? "local",
      },
      {
        headers: {
          "cache-control": "no-store",
        },
      },
    );
  }
  return null;
}

/** Every route is served on the Web. */
export function isRouteAvailable(_routeId: string | null): boolean {
  return true;
}
