import { getRequestEvent, query } from "$app/server";
import { redirect } from "@sveltejs/kit";

import { bootstrapFor } from "#lib/server/bootstrap.ts";
import { browserTimeZone } from "#lib/server/time-zone.ts";

import { layoutRouteData, type LayoutRouteData } from "./route-data";

/**
 * The signed-in session and its whole library snapshot. Pages project the snapshot locally, so
 * client navigation between library views needs no request; mutations refresh this query.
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
  });
});
