import { browser } from "$app/env";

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
