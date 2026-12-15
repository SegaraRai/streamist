/** A date without its time, for when something was made or joined. */
export function formatDay(value: string, locale: string | undefined): string {
  return new Date(value).toLocaleDateString(locale);
}

/** A date with its time to the minute, for when something was last used or expires. */
export function formatMoment(value: string, locale: string | undefined): string {
  return new Date(value).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}
