import type { RequestEvent } from "@sveltejs/kit";

import { pageCookies } from "#lib/page-cookies.ts";

/**
 * The time zone the browser named, so that dates the server renders read as they will once the
 * page hydrates. A first visit has none yet and renders in UTC.
 */
export function browserTimeZone(event: RequestEvent): string {
  const value = event.cookies.get(pageCookies.timeZone);
  if (!value) {
    return "UTC";
  }
  try {
    // An unknown zone throws; a known one comes back in its canonical name.
    return new Intl.DateTimeFormat("en", {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}
