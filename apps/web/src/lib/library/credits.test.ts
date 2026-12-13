import { describe, expect, it } from "vite-plus/test";

import {
  creditDrafts,
  creditPayload,
  creditsAreValid,
  creditSearchText,
  displayCredits,
} from "./credits";

describe("structured credit editing", () => {
  it("creates editable rows without exposing a delimiter syntax", () => {
    expect(creditDrafts([{ artistId: "artist-a", role: "Composer" }])).toEqual([
      { key: "credit-0", artistId: "artist-a", role: "Composer" },
    ]);
  });

  it("normalizes structured rows to the existing command payload", () => {
    expect(creditPayload([{ key: "row-a", artistId: " artist-a ", role: " Producer " }])).toEqual([
      { artistId: "artist-a", role: "Producer" },
    ]);
  });

  it("rejects incomplete contributor rows", () => {
    expect(creditsAreValid([{ key: "row-a", artistId: "artist-a", role: "" }])).toBe(false);
    expect(creditsAreValid([{ key: "row-a", artistId: "", role: "Composer" }])).toBe(false);
  });
});

it("preserves credited names and join phrases and searches non-performing roles", () => {
  const credits = [
    { artistId: "a", artistName: "Alice", creditedAs: "A", role: "primary", joinPhrase: " × " },
    { artistId: "b", artistName: "Bob", role: "featured" },
    { artistId: "c", artistName: "Composer", aliases: ["C"], role: "composer" },
  ];
  expect(displayCredits(credits, "fallback")).toBe("A × Bob");
  expect(creditPayload(creditDrafts(credits))[0]).toEqual({
    artistId: "a",
    role: "primary",
    creditedAs: "A",
    joinPhrase: " × ",
  });
  expect(creditSearchText(credits)).toContain("Composer  C");
});
