import { describe, expect, it } from "vite-plus/test";

import {
  creditDrafts,
  creditPayload,
  creditsAreValid,
  creditSearchText,
  displayCredits,
  formatCreditRoles,
  groupCreditsByRole,
} from "./credits";

describe("structured credit editing", () => {
  it("creates editable rows without exposing a delimiter syntax", () => {
    expect(creditDrafts([{ artistId: "artist-a", role: "composer", roleLabel: "Music" }])).toEqual([
      { key: "credit-0", artistId: "artist-a", role: "composer", roleLabel: "Music" },
    ]);
  });

  it("trims rows into the command payload and drops empty labels", () => {
    expect(
      creditPayload([
        { key: "row-a", artistId: " artist-a ", role: "producer", roleLabel: " ", creditedAs: "" },
      ]),
    ).toEqual([{ artistId: "artist-a", role: "producer" }]);
  });

  it("requires an artist on every row and one primary artist", () => {
    expect(creditsAreValid([{ key: "row-a", artistId: "", role: "primary" }])).toBe(false);
    expect(creditsAreValid([{ key: "row-a", artistId: "artist-a", role: "composer" }])).toBe(false);
    expect(creditsAreValid([{ key: "row-a", artistId: "artist-a", role: "primary" }])).toBe(true);
  });
});

it("joins performers with the join before each credit and searches other roles", () => {
  const credits = [
    { artistId: "a", artistName: "Alice", creditedAs: "A", role: "primary" as const },
    { artistId: "b", artistName: "Bob", role: "primary" as const, leadingJoin: " × " },
    { artistId: "c", artistName: "Carol", role: "featured" as const },
    { artistId: "d", artistName: "Composer", aliases: ["D"], role: "composer" as const },
  ];
  expect(displayCredits(credits, "fallback")).toBe("A × Bob feat. Carol");
  expect(displayCredits([credits[3]], "fallback")).toBe("fallback");
  expect(creditPayload(creditDrafts(credits))[1]).toEqual({
    artistId: "b",
    role: "primary",
    leadingJoin: " × ",
  });
  expect(creditSearchText(credits)).toContain("Composer  D");
});

it("groups credits in canonical role order and formats custom role labels", () => {
  const credits = [
    { artistId: "c", artistName: "Carol", role: "composer" as const },
    { artistId: "a", artistName: "Alice", role: "primary" as const },
    {
      artistId: "d",
      artistName: "Dave",
      role: "arranger" as const,
      roleLabel: "Strings arrangement",
    },
    { artistId: "b", artistName: "Bob", role: "composer" as const },
  ];
  expect(groupCreditsByRole(credits).map(({ role, credits: list }) => [role, list.length])).toEqual(
    [
      ["primary", 1],
      ["composer", 2],
      ["arranger", 1],
    ],
  );
  expect(
    formatCreditRoles(
      [
        { role: "composer" },
        { role: "arranger", roleLabel: "Strings arrangement" },
        { role: "composer" },
      ],
      (descriptor) => descriptor.message ?? "",
    ),
  ).toBe("Composer, Strings arrangement");
});
