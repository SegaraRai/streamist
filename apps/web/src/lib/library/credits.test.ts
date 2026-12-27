import { describe, expect, it } from "vite-plus/test";

import {
  creditDrafts,
  creditPayload,
  creditsAreValid,
  groupCreditsByRole,
  moveCredit,
  type CreditPayload,
} from "./credits.ts";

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

it("keeps the join before each credit", () => {
  const credits = [
    { artistId: "a", artistName: "Alice", creditedAs: "A", role: "primary" as const },
    { artistId: "b", artistName: "Bob", role: "primary" as const, leadingJoin: " × " },
    { artistId: "c", artistName: "Carol", role: "featured" as const },
    { artistId: "d", artistName: "Composer", aliases: ["D"], role: "composer" as const },
  ];
  expect(creditPayload(creditDrafts(credits))[1]).toEqual({
    artistId: "b",
    role: "primary",
    leadingJoin: " × ",
  });
});

it("groups credits in canonical role order", () => {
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
});

describe("moving credits", () => {
  const primary = (artistId: string, leadingJoin?: string): CreditPayload => ({
    artistId,
    role: "primary",
    ...(leadingJoin && { leadingJoin }),
  });
  const composer: CreditPayload = { artistId: "x", role: "composer" };
  const move = (credits: CreditPayload[], artistId: string, direction: -1 | 1) => {
    const drafts = creditDrafts(credits);
    const { key } = drafts.find((draft) => draft.artistId === artistId)!;
    return creditPayload(moveCredit(drafts, key, direction));
  };

  it("passes credits shown elsewhere and hands the join to the new second credit", () => {
    const moved = move([primary("a"), composer, primary("b", " & ")], "b", -1);
    expect(moved).toEqual([primary("b"), primary("a", " & "), composer]);
    expect(move(moved, "b", 1)).toEqual([primary("a"), primary("b", " & "), composer]);
  });

  it("keeps joins with their credits away from the start and between roles", () => {
    const featured: CreditPayload = { artistId: "c", role: "featured", leadingJoin: " feat. " };
    expect(move([primary("a"), primary("b", " & "), featured], "c", -1)).toEqual([
      primary("a"),
      featured,
      primary("b", " & "),
    ]);
    expect(move([primary("a"), featured], "c", -1)).toEqual([featured, primary("a")]);
  });

  it("does nothing past the ends of a group", () => {
    const credits = [composer, primary("a"), primary("b")];
    expect(move(credits, "x", 1)).toEqual(credits);
    expect(move(credits, "a", -1)).toEqual(credits);
    expect(move(credits, "b", 1)).toEqual(credits);
  });
});
