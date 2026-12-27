import { dev } from "$app/env";
import type { RequestEvent } from "@sveltejs/kit";

import { fixtureApiRequest } from "#fixtures/server";

const DECODED_RESPONSE_HEADERS = ["content-encoding", "content-length", "transfer-encoding"];

export type WebBindings = (typeof import("cloudflare:workers"))["env"];

/**
 * The Worker's bindings. adapter-cloudflare passes them only through `cloudflare:workers` (not
 * `event.platform`) and provides that module in development; elsewhere, such as unit tests, there
 * are none.
 */
async function workerBindings(): Promise<WebBindings> {
  try {
    return (await import("cloudflare:workers")).env;
  } catch {
    return {};
  }
}

/**
 * Forwards an API request to the API Worker. Cloudflare routes public API paths straight to the
 * API Worker; this path serves SSR requests and local development.
 */
export async function proxyApiRequest(
  request: Request,
  url: URL,
  bindings?: WebBindings,
): Promise<Response> {
  const fixture = await fixtureApiRequest(request, url);
  if (fixture) {
    return fixture;
  }

  const env = bindings ?? (await workerBindings());
  const target = new URL(`${url.pathname}${url.search}`, "https://streamist-api.internal");
  const forwarded = new Request(target, request);

  if (env.API) {
    return env.API.fetch(forwarded);
  }

  const apiOrigin =
    env.API_ORIGIN ?? (dev ? process.env.API_ORIGIN : undefined) ?? "http://localhost:8716";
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

/** Always null on web because browsers do not expose the OS device name in requests. */
export function systemDeviceName(_request: Request): string | null {
  return null;
}

/** Always false on web because browsers render their own window chrome. */
export function drawsTitleBar(_request: Request): boolean {
  return false;
}

/** Handles Web Worker-only endpoints before SvelteKit route resolution. */
export async function platformResponse(
  event: RequestEvent,
  bindings?: WebBindings,
): Promise<Response | null> {
  if (event.url.pathname === "/.well-known/streamist-release") {
    return Response.json(
      {
        ok: true,
        service: "streamist-web",
        releaseId: (bindings ?? (await workerBindings())).WEB_RELEASE_ID ?? "local",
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
