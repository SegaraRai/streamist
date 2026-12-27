import type { RequestEvent } from "@sveltejs/kit";

import { pageCookies } from "#lib/page-cookies.ts";

/**
 * Reads and validates the browser's IANA time zone cookie for SSR date formatting, defaulting to
 * `"UTC"` on first visit or invalid values.
 */
export function browserTimeZone(event: RequestEvent): string {
  const value = event.cookies.get(pageCookies.timeZone);
  if (!value) {
    return "UTC";
  }
  try {
    // Validate and canonicalize the IANA time zone name; unknown values throw.
    return new Intl.DateTimeFormat("en", {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}
