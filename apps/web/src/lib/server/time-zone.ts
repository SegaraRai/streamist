import type { RequestEvent } from "@sveltejs/kit";

/** The cookie in which the browser names its time zone; the app state writes it. */
export const TIME_ZONE_COOKIE = "streamist_tz";

/**
 * The time zone the browser named, so that dates the server renders read as they will once the
 * page hydrates. A first visit has none yet and renders in UTC.
 */
export function browserTimeZone(event: RequestEvent): string {
  const value = event.cookies.get(TIME_ZONE_COOKIE);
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
