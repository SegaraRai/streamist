import { getRequestEvent, query } from "$app/server";
import { redirect } from "@sveltejs/kit";

import { pageCookies } from "#lib/page-cookies.ts";
import { bootstrapFor } from "#lib/server/bootstrap.ts";
import { browserTimeZone } from "#lib/server/time-zone.ts";
import { defaultDeviceName } from "#lib/settings/device-settings-state.svelte.ts";
import { parseDeviceSettings } from "#lib/settings/device-settings.ts";
import { systemDeviceName } from "#platform/server";

import { layoutRouteData, type LayoutRouteData } from "./route-data.ts";

/**
 * What a signed-in page starts from: the session, the profiles and the library, whole or the part
 * the page shows. Only the app layout reads it, to seed `AppState`, from which everything renders;
 * client navigation needs no request, and what changes later changes the state, not this query.
 */
export const getAppData = query(async (): Promise<LayoutRouteData> => {
  const event = getRequestEvent();
  const bootstrap = await bootstrapFor(event);
  if (!bootstrap) {
    redirect(303, "/login");
  }
  return layoutRouteData({
    ...bootstrap,
    timeZone: browserTimeZone(event),
    hints: {
      deviceId: event.cookies.get(pageCookies.device) ?? null,
      settings: parseDeviceSettings(event.cookies.get(pageCookies.settings)),
      defaultDeviceName:
        systemDeviceName(event.request) ??
        defaultDeviceName(event.request.headers.get("user-agent") ?? ""),
      wideScreen: event.cookies.get(pageCookies.wide) === "true",
    },
  });
});
