import { describe, expect, it } from "vite-plus/test";

import { splitRequest, suggestSplit } from "./artist-split.ts";

describe("suggested splits", () => {
  it("keeps the joins of a featuring list as written", () => {
    expect(suggestSplit("星屑工房 feat.朝倉澪")).toEqual([
      { name: "星屑工房", role: "primary" },
      { name: "朝倉澪", role: "featured", leadingJoin: " feat." },
    ]);
    expect(suggestSplit("A & B feat. C, D")).toEqual([
      { name: "A & B", role: "primary" },
      { name: "C", role: "featured", leadingJoin: " feat. " },
      { name: "D", role: "featured", leadingJoin: ", " },
    ]);
    expect(suggestSplit("A (feat. B)")).toEqual([
      { name: "A", role: "primary" },
      { name: "B", role: "featured", leadingJoin: " feat. " },
    ]);
  });

  it("credits voice actors as vocalists and keeps the whole text on the character", () => {
    expect(suggestSplit("風見ひなた（CV.白石結衣）")).toEqual([
      { name: "風見ひなた", role: "primary", creditedAs: "風見ひなた（CV.白石結衣）" },
      { name: "白石結衣", role: "vocalist", roleLabel: "CV" },
    ]);
    expect(suggestSplit("A (CV: X)＆B (CV: Y、Z)")).toEqual([
      { name: "A", role: "primary", creditedAs: "A (CV: X)" },
      { name: "B", role: "primary", creditedAs: "B (CV: Y、Z)", leadingJoin: "＆" },
      { name: "X", role: "vocalist", roleLabel: "CV" },
      { name: "Y", role: "vocalist", roleLabel: "CV" },
      { name: "Z", role: "vocalist", roleLabel: "CV" },
    ]);
  });

  it("does not guess from other punctuation", () => {
    for (const name of [
      "Simon & Garfunkel",
      "月城圭 (Lumen Works)",
      "Earth, Wind & Fire",
      "Daft Punk",
      "Lift Off",
      "CV Boys",
    ]) {
      expect(suggestSplit(name), name).toBeNull();
    }
  });
});

describe("split requests", () => {
  const names = new Map([["a", "A"]]);
  const a = { key: "1", artistId: "a", role: "primary" as const, leadingJoin: " x " };
  const b = { key: "2", artistId: "b", role: "featured" as const, leadingJoin: " feat. " };

  it("puts the first primary artist in the place of the split credit", () => {
    expect(splitRequest("s", [null], [b, a], { b: "B" }, names)).toEqual({
      sourceArtistId: "s",
      creditedAs: [null],
      parts: [
        { artistId: "a" },
        { artistId: "b", createName: "B", role: "featured", leadingJoin: " feat. " },
      ],
    });
  });

  it("is incomplete without two distinct artists, a primary one and a wording to split", () => {
    expect(splitRequest("s", [null], [a], {}, names)).toBeNull();
    expect(splitRequest("s", [null], [a, { ...a, key: "3" }], {}, names)).toBeNull();
    expect(splitRequest("s", [null], [b, { ...b, artistId: "c" }], {}, names)).toBeNull();
    expect(splitRequest("s", [null], [a, { ...b, artistId: "s" }], {}, names)).toBeNull();
    expect(splitRequest("s", [], [a, b], {}, names)).toBeNull();
  });
});
