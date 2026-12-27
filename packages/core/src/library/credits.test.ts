import { describe, expect, it } from "vite-plus/test";

import {
  ArtistCreditSchema,
  formatArtistCredits,
  isPerformingCredit,
  primaryArtistId,
} from "./credits.ts";

const credit = (
  artistName: string,
  role: "primary" | "featured" | "composer",
  leadingJoin?: string,
) => ({
  artistName,
  role,
  ...(leadingJoin !== undefined && { leadingJoin }),
});

describe("artist credit lines", () => {
  it("shows the join before each performer and never before the first", () => {
    expect(
      formatArtistCredits([
        credit("A", "primary", " should not show "),
        credit("B", "primary", " & "),
        credit("C", "featured"),
        credit("D", "featured"),
      ]),
    ).toBe("A & B feat. C, D");
  });

  it("leaves non-performing roles out of the line", () => {
    expect(formatArtistCredits([credit("Writer", "composer"), credit("A", "primary", " x ")])).toBe(
      "A",
    );
  });

  it("counts a vocalist as performing without naming it in the line", () => {
    const vocalist = { artistName: "Actor", role: "vocalist" as const };
    expect(formatArtistCredits([credit("Character", "primary"), vocalist])).toBe("Character");
    expect(isPerformingCredit(vocalist)).toBe(true);
    expect(isPerformingCredit({ role: "performer" })).toBe(false);
  });

  it("files an album under its first primary credit", () => {
    expect(
      primaryArtistId([
        { artistId: "composer", role: "composer" },
        { artistId: "first", role: "primary" },
        { artistId: "second", role: "primary" },
      ]),
    ).toBe("first");
    expect(primaryArtistId([])).toBeNull();
  });

  it("accepts only known roles", () => {
    const artistId = "0190f8a4-0000-7000-8000-000000000001";
    expect(ArtistCreditSchema.safeParse({ artistId, role: "guest" }).success).toBe(false);
    expect(ArtistCreditSchema.parse({ artistId })).toMatchObject({ role: "primary" });
  });
});

it("formats performing credits with leading joins and omits non-performing roles", () => {
  const credits = [
    { artistName: "Alice", creditedAs: "A", role: "primary" as const },
    { artistName: "Bob", role: "primary" as const, leadingJoin: " × " },
    { artistName: "Carol", role: "featured" as const },
    { artistName: "Composer", role: "composer" as const },
  ];
  expect(formatArtistCredits(credits)).toBe("A × Bob feat. Carol");
  expect(formatArtistCredits(credits.slice(3))).toBe("");
});
