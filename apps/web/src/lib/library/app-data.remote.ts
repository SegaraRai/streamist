import { getRequestEvent, query } from "$app/server";
import { redirect } from "@sveltejs/kit";

import { downloadableAppFor } from "#lib/about/app-download.ts";
import { pageCookies } from "#lib/page-cookies.ts";
import { bootstrapFor } from "#lib/server/bootstrap.ts";
import { browserTimeZone } from "#lib/server/time-zone.ts";
import { defaultDeviceName } from "#lib/settings/device-settings-state.svelte.ts";
import { parseDeviceSettings } from "#lib/settings/device-settings.ts";
import { systemDeviceName } from "#platform/server";
import { target } from "#platform/target";

import { layoutRouteData, type LayoutRouteData } from "./route-data.ts";

/**
 * SSR bootstrap query returning the signed-in session, profiles, and full or partial library
 * snapshot. Called only by the app layout to seed `AppState`; subsequent client navigations and
 * mutations read from and update `AppState` directly without re-running this query.
 */
export const getAppData = query(async (): Promise<LayoutRouteData> => {
  const event = getRequestEvent();
  const bootstrap = await bootstrapFor(event);
  if (!bootstrap) {
    redirect(303, "/login");
  }
  const userAgent = event.request.headers.get("user-agent") ?? "";
  return layoutRouteData({
    ...bootstrap,
    timeZone: browserTimeZone(event),
    hints: {
      deviceId: event.cookies.get(pageCookies.device) ?? null,
      settings: parseDeviceSettings(event.cookies.get(pageCookies.settings)),
      defaultDeviceName: systemDeviceName(event.request) ?? defaultDeviceName(userAgent),
      downloadableApp: target === "web" ? downloadableAppFor(userAgent) : null,
      wideScreen: event.cookies.get(pageCookies.wide) === "true",
    },
  });
});
