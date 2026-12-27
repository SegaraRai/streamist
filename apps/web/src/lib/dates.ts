import { browser } from "$app/env";
import type { ReleaseDate } from "@streamist/core/library";

/**
 * Locale and time zone configuration for date formatting. Because SSR does not know the client's
 * time zone directly, it uses the `timeZone` cookie value while the browser uses its local zone.
 */
export interface DateDisplay {
  locale: string | undefined;
  timeZone: string | undefined;
}

export function dateDisplay(locale: string | undefined, serverTimeZone: string): DateDisplay {
  return {
    locale,
    timeZone: browser ? undefined : serverTimeZone,
  };
}

/** Formats an ISO timestamp as a date without time (e.g. creation or join dates). */
export function formatDay(value: string, display: DateDisplay): string {
  return new Date(value).toLocaleDateString(display.locale, {
    timeZone: display.timeZone,
  });
}

/** Formats an ISO timestamp as a short date and time to the minute (e.g. last-used or expiry). */
export function formatMoment(value: string, display: DateDisplay): string {
  return new Date(value).toLocaleString(display.locale, {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: display.timeZone,
  });
}

/**
 * Formats a release date according to its known precision (year, month, or day) in UTC so the
 * calendar date is identical across time zones.
 */
export function formatReleaseDay(date: ReleaseDate, locale: string | undefined): string {
  const year = date.value.slice(0, 4);
  if (date.precision === "year") {
    return year;
  }
  return new Date(`${date.value.slice(0, 10)}T00:00:00Z`).toLocaleDateString(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    ...(date.precision === "day" ? { day: "numeric" } : {}),
  });
}
