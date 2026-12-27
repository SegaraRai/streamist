import type { ReleaseDate } from "./entities.ts";

/**
 * Parses a release date string from tags or CUE sheets (e.g., `2001`, `2001-02`, `2001/02/03`).
 * Preserves the input's precision and fills omitted month/day components with `01`.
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

/** Formats a release date truncated to its known precision (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
export function formatReleaseDate(date: ReleaseDate): string {
  return date.value.slice(0, date.precision === "year" ? 4 : date.precision === "month" ? 7 : 10);
}

/** Returns the 4-digit year string of a release date, or null if absent. */
export function releaseYear(date: ReleaseDate | null | undefined): string | null {
  return date ? date.value.slice(0, 4) : null;
}

/** Returns true if two release dates have the same precision and formatted value. */
export function sameReleaseDate(left: ReleaseDate | null, right: ReleaseDate | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.precision === right.precision &&
      formatReleaseDate(left) === formatReleaseDate(right))
  );
}
