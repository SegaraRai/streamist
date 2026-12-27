import { describe, expect, it } from "vite-plus/test";

import { formatReleaseDate, releaseDateFromText, sameReleaseDate } from "./release-date.ts";

describe("release dates", () => {
  it("infers date precision from the input string", () => {
    expect(releaseDateFromText("2001")).toEqual({ value: "2001-01-01", precision: "year" });
    expect(releaseDateFromText("2001/2")).toEqual({ value: "2001-02-01", precision: "month" });
    // Explicit January 1 preserves day precision.
    expect(releaseDateFromText("2001.01.01")).toEqual({ value: "2001-01-01", precision: "day" });
    expect(releaseDateFromText("2001-02-03T10:00:00Z")?.precision).toBe("day");
    expect(releaseDateFromText("2001-02-30")).toBeNull();
    expect(releaseDateFromText("Spring 2001")).toBeNull();
  });

  it("formats and compares release dates according to their precision", () => {
    const year = { value: "2001-01-01", precision: "year" } as const;
    expect(formatReleaseDate(year)).toBe("2001");
    expect(formatReleaseDate({ value: "2001-02-01", precision: "month" })).toBe("2001-02");
    expect(sameReleaseDate(year, { value: "2001-06-01", precision: "year" })).toBe(true);
    expect(sameReleaseDate(year, { value: "2001-01-01", precision: "day" })).toBe(false);
    expect(sameReleaseDate(null, null)).toBe(true);
  });
});
