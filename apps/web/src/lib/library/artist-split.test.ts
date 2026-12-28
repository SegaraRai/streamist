import { describe, expect, it } from "vite-plus/test";

import { artistNamed, splitRequest, suggestSplit } from "./artist-split.ts";

describe("suggested splits", () => {
  it("keeps the joins of a featuring list as written", () => {
    expect(suggestSplit("星屑工房 feat.朝倉澪")).toEqual([
      { name: "星屑工房", role: "primary" },
      { name: "朝倉澪", role: "featured", leadingJoin: " feat." },
    ]);
    expect(suggestSplit("A & B feat. C, D")).toEqual([
      { name: "A", role: "primary" },
      { name: "B", role: "primary", leadingJoin: " & " },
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
    expect(suggestSplit("A (CV : X)")).toEqual([
      { name: "A", role: "primary", creditedAs: "A (CV : X)" },
      { name: "X", role: "vocalist", roleLabel: "CV" },
    ]);
    expect(suggestSplit("A (CV: X)＆B (CV: Y、Z)")).toEqual([
      { name: "A", role: "primary", creditedAs: "A (CV: X)" },
      { name: "B", role: "primary", creditedAs: "B (CV: Y、Z)", leadingJoin: "＆" },
      { name: "X", role: "vocalist", roleLabel: "CV" },
      { name: "Y", role: "vocalist", roleLabel: "CV" },
      { name: "Z", role: "vocalist", roleLabel: "CV" },
    ]);
  });

  it("reads full-width labels", () => {
    expect(suggestSplit("ミルカ（ＣＶ：青井すず）、ノエル（ＣＶ：森野ことり）")).toEqual([
      { name: "ミルカ", role: "primary", creditedAs: "ミルカ（ＣＶ：青井すず）" },
      {
        name: "ノエル",
        role: "primary",
        creditedAs: "ノエル（ＣＶ：森野ことり）",
        leadingJoin: "、",
      },
      { name: "青井すず", role: "vocalist", roleLabel: "CV" },
      { name: "森野ことり", role: "vocalist", roleLabel: "CV" },
    ]);
    expect(suggestSplit("星屑工房 ｆｅａｔ．朝倉澪")).toEqual([
      { name: "星屑工房", role: "primary" },
      { name: "朝倉澪", role: "featured", leadingJoin: " ｆｅａｔ．" },
    ]);
  });

  it("divides plain lists at every join outside parentheses", () => {
    for (const join of [" / ", "/", "／", " × ", "×", " & ", "、", ", "]) {
      expect(suggestSplit(`A${join}B (C / D)`), join).toEqual([
        { name: "A", role: "primary" },
        { name: "B", role: "primary", creditedAs: "B (C / D)", leadingJoin: join },
        { name: "C", role: "vocalist" },
        { name: "D", role: "vocalist" },
      ]);
    }
  });

  const named = (name: string, ...known: string[]) =>
    suggestSplit(name, (text) => known.includes(text))?.map((part) => part.name);

  it("keeps a known artist whose name contains a join, unless a piece is known too", () => {
    expect(named("A, Fire/works, 7時、夜。", "Fire/works", "7時、夜。")).toEqual([
      "A",
      "Fire/works",
      "7時、夜。",
    ]);
    expect(named("A / B / C", "A / B", "A")).toEqual(["A", "B", "C"]);
    // The artist being split is known itself.
    expect(named("A & B", "A & B")).toEqual(["A", "B"]);
  });

  it("divides at a middle dot only where it separates people", () => {
    expect(named("ミロ・ノイマン")).toBeUndefined();
    expect(named("朝倉澪・白石結衣")).toBeUndefined();
    expect(named("朝倉澪・白石結衣", "白石結衣")).toEqual(["朝倉澪", "白石結衣"]);
    expect(named("朝倉澪 ・ 白石結衣")).toEqual(["朝倉澪", "白石結衣"]);
    expect(named("A feat.朝倉澪・白石結衣")).toEqual(["A", "朝倉澪", "白石結衣"]);
    expect(named("A feat.ミロ・ノイマン", "ミロ・ノイマン")).toEqual(["A", "ミロ・ノイマン"]);
    expect(named("ミロ・ノイマン（CV：X・Y）")).toEqual(["ミロ・ノイマン", "X", "Y"]);
  });

  it("reads singers without parentheses or without CV", () => {
    expect(suggestSplit("風見ひなた CV:白石結衣")).toEqual([
      { name: "風見ひなた", role: "primary", creditedAs: "風見ひなた CV:白石結衣" },
      { name: "白石結衣", role: "vocalist", roleLabel: "CV" },
    ]);
    expect(suggestSplit("風見ひなた（白石結衣）")).toEqual([
      { name: "風見ひなた", role: "primary", creditedAs: "風見ひなた（白石結衣）" },
      { name: "白石結衣", role: "vocalist" },
    ]);
    expect(named("A, 月城圭 (Lumen Works)", "月城圭 (Lumen Works)")).toEqual([
      "A",
      "月城圭 (Lumen Works)",
    ]);
  });

  it("names each artist once", () => {
    expect(named("A (CV: X)、B (CV: X)")).toEqual(["A", "B", "X"]);
  });

  it("suggests nothing for a single name", () => {
    for (const name of ["A / ", "feat. A", "Daft Punk", "Lift Off", "CV Boys"]) {
      expect(suggestSplit(name), name).toBeNull();
    }
  });
});

describe("matching artists", () => {
  it("prefers a name to an alias, then the most credits", () => {
    const artists = [
      { id: "alias", title: "Z", aliases: ["Ａ"] },
      { id: "few", title: "A" },
      { id: "many", title: "a" },
    ];
    const counts = new Map([
      ["alias", 9],
      ["few", 1],
      ["many", 3],
    ]);
    expect(artistNamed("A", artists, counts)?.id).toBe("many");
    expect(artistNamed("A", artists.slice(0, 1), counts)?.id).toBe("alias");
    expect(artistNamed("B", artists, counts)).toBeUndefined();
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
