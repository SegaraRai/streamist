import { version } from "$app/env";
import { handle as stillwind } from "@stillwind/integration/sveltekit/handle";
import { isApiPath } from "@streamist/core/api";
import { error, redirect } from "@sveltejs/kit";
import { sequence, type Handle } from "@sveltejs/kit/hooks";
import { themePrelude, themePreludeHash } from "virtual:streamist-theme-prelude";

import { prepareFixtureRequest } from "#fixtures/server";
import { isForAccount, localeFrom } from "#lib/i18n/locale.ts";
import { bootstrapQuery } from "#lib/library/page-view.ts";
import { VERSION_HEADER } from "#lib/offline/offline-page.ts";
import { pageCookies } from "#lib/page-cookies.ts";
import { bootstrapFor, pageUrlOf, resolveCollectionRedirect } from "#lib/server/bootstrap.ts";
import { accountLocale, requestLocale } from "#lib/server/locale.ts";
import { parseDeviceSettings } from "#lib/settings/device-settings.ts";
import { scopeFromPath } from "#platform/scope";
import {
  drawsTitleBar,
  isRouteAvailable,
  platformResponse,
  proxyApiRequest,
} from "#platform/server";

const THEME_PRELUDE_MARKER = "<script data-streamist-theme-prelude></script>";

function addThemePreludeCspHash(response: Response): void {
  const current = response.headers.get("content-security-policy");
  if (!current) {
    return;
  }
  const hash = `'${themePreludeHash}'`;
  const directives = current.split(";").map((directive) => directive.trim());
  const scriptIndex = directives.findIndex((directive) => directive.startsWith("script-src "));
  const script = directives[scriptIndex];
  if (script === undefined) {
    directives.push(`script-src 'self' ${hash}`);
  } else if (!script.split(/\s+/u).includes(hash)) {
    directives[scriptIndex] = `${script} ${hash}`;
  }
  response.headers.set("content-security-policy", directives.join("; "));
}

export function isProtectedRoute(routeId: string | null): boolean {
  // Actual pages are private by default. Public pages must opt out structurally
  // by living in the (public) route group, which does not affect their URLs.
  return routeId !== null && !routeId.startsWith("/(public)");
}

export const handleApplication: Handle = async ({ event, resolve }) => {
  prepareFixtureRequest(event);
  event.locals.pageUrl = pageUrlOf(event);
  // Remote queries have no route and omit partial library data for large libraries; the calling
  // page (e.g. after registration) is already running and loads the full library client-side.
  event.locals.bootstrapQuery = bootstrapQuery(
    event,
    event.url.searchParams,
    parseDeviceSettings(event.cookies.get(pageCookies.settings)),
  ).toString();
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

  // Unscoped native requests redirect to `/` so the native host can route to the last active account.
  const protectedRoute = isProtectedRoute(event.route.id);
  if (protectedRoute && !scopeFromPath(event.url.pathname)) {
    redirect(303, "/");
  }

  // Remote functions read the same bootstrap; resolving it here only adds the redirect.
  const bootstrap = protectedRoute ? await bootstrapFor(event) : null;
  if (protectedRoute && !bootstrap) {
    const returnTo = `${event.url.pathname}${event.url.search}`;
    redirect(303, `/login?returnTo=${encodeURIComponent(returnTo)}`);
  }
  if (protectedRoute && bootstrap) {
    const destination = await resolveCollectionRedirect(event, bootstrap);
    if (destination) {
      redirect(303, destination);
    }
  }

  // Pre-sign-in pages use the locale negotiated from the request headers.
  const language = bootstrap
    ? localeFrom(bootstrap.session.user.locale)
    : isForAccount(event.route.id)
      ? await accountLocale(event)
      : requestLocale(event.request);
  const titleBar = drawsTitleBar ? " data-title-bar" : "";
  const response = await resolve(event, {
    transformPageChunk: ({ html }) =>
      html
        .replace('<html lang="en">', `<html lang="${language}"${titleBar}>`)
        .replace(
          THEME_PRELUDE_MARKER,
          () => `<script data-streamist-theme-prelude>${themePrelude}</script>`,
        ),
  });
  if (response.headers.get("content-type")?.startsWith("text/html")) {
    addThemePreludeCspHash(response);
    // Do not cache HTML across releases: it references that release's immutable client assets, and
    // also depends on the account, language, and cookies.
    response.headers.set("cache-control", "no-store");
    response.headers.set(VERSION_HEADER, version);
  }
  return response;
};

// In development, inject styles for rendered modules into server-rendered HTML.
export const handle = import.meta.env.DEV
  ? sequence(handleApplication, stillwind)
  : handleApplication;
