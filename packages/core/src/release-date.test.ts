import { describe, expect, it } from "vite-plus/test";

import {
  formatReleaseDate,
  releaseDateFromText,
  sameReleaseDate,
  trackReleaseDate,
} from "./release-date.ts";

describe("release dates", () => {
  it("takes the precision a text gives", () => {
    expect(releaseDateFromText("2001")).toEqual({ value: "2001-01-01", precision: "year" });
    expect(releaseDateFromText("2001/2")).toEqual({ value: "2001-02-01", precision: "month" });
    // New Year's Day stays a day.
    expect(releaseDateFromText("2001.01.01")).toEqual({ value: "2001-01-01", precision: "day" });
    expect(releaseDateFromText("2001-02-03T10:00:00Z")?.precision).toBe("day");
    expect(releaseDateFromText("2001-02-30")).toBeNull();
    expect(releaseDateFromText("Spring 2001")).toBeNull();
  });

  it("formats and compares as precisely as known", () => {
    const year = { value: "2001-01-01", precision: "year" } as const;
    expect(formatReleaseDate(year)).toBe("2001");
    expect(formatReleaseDate({ value: "2001-02-01", precision: "month" })).toBe("2001-02");
    expect(sameReleaseDate(year, { value: "2001-06-01", precision: "year" })).toBe(true);
    expect(sameReleaseDate(year, { value: "2001-01-01", precision: "day" })).toBe(false);
    expect(sameReleaseDate(null, null)).toBe(true);
  });

  it("gives a track its album's date unless it has its own", () => {
    const album = { releaseDate: { value: "2001-01-01", precision: "year" } as const };
    expect(trackReleaseDate({ releaseDate: null }, album)).toBe(album.releaseDate);
    const own = { value: "1990-01-01", precision: "year" } as const;
    expect(trackReleaseDate({ releaseDate: own }, album)).toBe(own);
  });
});
