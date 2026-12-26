import { browser } from "$app/env";
import type { ReleaseDate } from "@streamist/core/library";

/**
 * How dates read: in the viewer's language, and in their time zone. The server does not know
 * the zone, so it renders in the one the browser named in its cookie (`timeZone`); the browser
 * renders in its own.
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

/** A date without its time, for when something was made or joined. */
export function formatDay(value: string, display: DateDisplay): string {
  return new Date(value).toLocaleDateString(display.locale, {
    timeZone: display.timeZone,
  });
}

/** A date with its time to the minute, for when something was last used or expires. */
export function formatMoment(value: string, display: DateDisplay): string {
  return new Date(value).toLocaleString(display.locale, {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: display.timeZone,
  });
}

/**
 * A release date as precisely as it is known: a year, a month or a day. It is a calendar date,
 * the same in every time zone.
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
