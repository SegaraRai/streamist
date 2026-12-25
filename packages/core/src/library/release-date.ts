import type { ReleaseDate } from "./entities.ts";

/**
 * A release date as a tag or CUE sheet writes it, such as `2001`, `2001-02` or `2001/02/03`. The
 * precision is what the text gives; missing parts of the value are the first month or day.
 */
export function releaseDateFromText(text: string | null | undefined): ReleaseDate | null {
  const match = text?.trim().match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?/u);
  if (!match) {
    return null;
  }
  const [, year, month, day] = match as [string, string, string | undefined, string | undefined];
  const value = `${year}-${(month ?? "1").padStart(2, "0")}-${(day ?? "1").padStart(2, "0")}`;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(value)) {
    return null;
  }
  return { value, precision: day ? "day" : month ? "month" : "year" };
}

/** The date as precisely as it is known: `2001`, `2001-02` or `2001-02-03`. */
export function formatReleaseDate(date: ReleaseDate): string {
  return date.value.slice(0, date.precision === "year" ? 4 : date.precision === "month" ? 7 : 10);
}

/** The year of a date, as albums show it beside their artist. */
export function releaseYear(date: ReleaseDate | null | undefined): string | null {
  return date ? date.value.slice(0, 4) : null;
}

/** Whether two dates say the same, at the same precision. */
export function sameReleaseDate(left: ReleaseDate | null, right: ReleaseDate | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.precision === right.precision &&
      formatReleaseDate(left) === formatReleaseDate(right))
  );
}

/**
 * A track's release date. Albums hold the date; a track holds one only when it differs, as a
 * compilation's tracks do.
 */
export function trackReleaseDate(
  track: { releaseDate: ReleaseDate | null },
  album: { releaseDate: ReleaseDate | null } | null | undefined,
): ReleaseDate | null {
  return track.releaseDate ?? album?.releaseDate ?? null;
}
