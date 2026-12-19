import { version } from "$app/env";
import { error, redirect } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";
import { themePrelude, themePreludeHash } from "virtual:streamist-theme-prelude";

import { prepareFixtureRequest } from "#fixtures/server";
import { VERSION_HEADER } from "#lib/offline/offline-page.ts";
import { bootstrapFor, pageUrlOf } from "#lib/server/bootstrap.ts";
import { scopeFromPath } from "#platform/scope";
import { isRouteAvailable, platformResponse, proxyApiRequest } from "#platform/server";

export { proxyApiRequest };

const API_PATH_PREFIXES = ["/api/", "/media/", "/oauth/request/", "/internal/"];
const API_PATHS = new Set([
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/healthz",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/revoke",
]);
// Development SSR has no emitted stylesheet; Stillwind's Vite plugin serves the CSS of the
// rendered modules here (as its SvelteKit handle does). The app has no base path.
function withDevelopmentStyles(html: string) {
  return import.meta.env.DEV
    ? html.replace(
        "</head>",
        '<link rel="stylesheet" href="/__stillwind/style.css?environment=ssr"></head>',
      )
    : html;
}

const THEME_PRELUDE_MARKER = "<script data-streamist-theme-prelude></script>";

function addThemePreludeCspHash(response: Response): void {
  const current = response.headers.get("content-security-policy");
  if (!current) {
    return;
  }
  const hash = `'${themePreludeHash}'`;
  const directives = current.split(";").map((directive) => directive.trim());
  const scriptIndex = directives.findIndex((directive) => directive.startsWith("script-src "));
  if (scriptIndex === -1) {
    directives.push(`script-src 'self' ${hash}`);
  } else if (!directives[scriptIndex].split(/\s+/u).includes(hash)) {
    directives[scriptIndex] += ` ${hash}`;
  }
  response.headers.set("content-security-policy", directives.join("; "));
}

export function isProtectedRoute(routeId: string | null): boolean {
  // Actual pages are private by default. Public pages must opt out structurally
  // by living in the (public) route group, which does not affect their URLs.
  return routeId !== null && !routeId.startsWith("/(public)");
}

export function isApiPath(pathname: string): boolean {
  return API_PATHS.has(pathname) || API_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export const handle: Handle = async ({ event, resolve }) => {
  prepareFixtureRequest(event);
  event.locals.pageUrl = pageUrlOf(event);
  const early = await platformResponse(event);
  if (early) {
    return early;
  }
  if (isApiPath(event.url.pathname)) {
    return proxyApiRequest(event.request, event.url);
  }
  if (!isRouteAvailable(event.route.id)) {
    error(404, "Not found");
  }

  // A native page outside any account opens the last one instead; the host answers `/`.
  if (isProtectedRoute(event.route.id) && !scopeFromPath(event.url.pathname)) {
    redirect(303, "/");
  }

  // Remote functions read the same bootstrap; resolving it here only adds the redirect.
  if (isProtectedRoute(event.route.id) && !(await bootstrapFor(event))) {
    const returnTo = `${event.url.pathname}${event.url.search}`;
    redirect(303, `/login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const response = await resolve(event, {
    transformPageChunk: ({ html }) =>
      withDevelopmentStyles(
        html.replace(
          THEME_PRELUDE_MARKER,
          `<script data-streamist-theme-prelude>${themePrelude}</script>`,
        ),
      ),
  });
  if (response.headers.get("content-type")?.startsWith("text/html")) {
    addThemePreludeCspHash(response);
    // The Cloudflare adapter uses the Cache API for cacheable responses. HTML
    // must move atomically with its immutable client assets across releases.
    response.headers.set("cache-control", "no-store");
    response.headers.set(VERSION_HEADER, version);
  }
  return response;
};

// In development, adds the styles of the rendered modules to server-rendered pages.
