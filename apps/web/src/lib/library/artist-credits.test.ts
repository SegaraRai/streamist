import type { ArtistCreditView, Track } from "@streamist/client";
import { describe, expect, it } from "vite-plus/test";

import {
  creditWordings,
  vocalPairs,
  vocalPartners,
  wordingsWithoutAlias,
} from "./artist-credits.ts";

function credit(
  artistName: string,
  role: ArtistCreditView["role"] = "primary",
  creditedAs?: string,
): ArtistCreditView {
  return {
    artistId: artistName,
    artistName,
    role,
    creditedAs,
    ...(role === "vocalist" && { roleLabel: "CV" }),
  };
}

function library(...lists: ArtistCreditView[][]) {
  return {
    collections: [],
    tags: [],
    tracks: lists.map((credits, index): Track => ({
      id: `t${String(index)}`,
      title: "Song",
      artist: "Artist",
      album: "Album",
      duration: 180,
      accent: "#8093d8",
      credits,
    })),
  };
}

const pairs = (...credits: ArtistCreditView[]) =>
  vocalPairs(credits).map(({ vocalist, artist }) => [vocalist.artistName, artist.artistName]);

describe("vocalPairs", () => {
  it("pairs every vocalist with the only artist", () => {
    expect(
      pairs(credit("Prism Arc"), credit("Mio", "vocalist"), credit("Rena", "vocalist")),
    ).toEqual([
      ["Mio", "Prism Arc"],
      ["Rena", "Prism Arc"],
    ]);
  });

  it("follows names in the artist line over the order, ignoring width and spaces", () => {
    expect(
      pairs(
        credit("Hinata", "primary", "Hinata (CV. Yui Shiraishi)"),
        credit("Sora", "featured", "Sora（ＣＶ：ＮａｎａKisaragi）"),
        credit("Nana Kisaragi", "vocalist"),
        credit("Yui Shiraishi", "vocalist"),
      ),
    ).toEqual([
      ["Yui Shiraishi", "Hinata"],
      ["Nana Kisaragi", "Sora"],
    ]);
  });

  it("follows the order when parentheses cover several artists or name no one", () => {
    const expected = [
      ["Yui", "Hinata"],
      ["Nana", "Sora"],
    ];
    const singers = [credit("Yui", "vocalist"), credit("Nana", "vocalist")];
    expect(
      pairs(credit("Hinata"), credit("Sora", "primary", "Sora (Yui, Nana)"), ...singers),
    ).toEqual(expected);
    expect(pairs(credit("Hinata"), credit("Sora"), ...singers)).toEqual(expected);
  });

  it("pairs the rest after the named ones", () => {
    expect(
      pairs(
        credit("Hinata"),
        credit("Sora", "primary", "Sora (CV. Yui)"),
        credit("Yui", "vocalist"),
        credit("Nana", "vocalist"),
      ),
    ).toEqual([
      ["Yui", "Sora"],
      ["Nana", "Hinata"],
    ]);
  });

  it("leaves out vocalists it cannot place", () => {
    expect(pairs(credit("Hinata"), credit("Sora"), credit("Yui", "vocalist"))).toEqual([]);
    expect(pairs(credit("Yui", "vocalist"))).toEqual([]);
  });
});

describe("vocalPartners", () => {
  const songs = library(
    [credit("Hinata"), credit("Nana", "vocalist")],
    [credit("Hinata"), credit("Yui", "vocalist")],
    [credit("Hinata"), credit("Yui", "vocalist"), credit("Yui", "composer")],
    [credit("Sora"), credit("Yui", "vocalist")],
    [credit("Yui"), credit("Yui", "vocalist")],
  );

  it("links both ways, most shared works first", () => {
    expect(vocalPartners(songs, "Hinata")).toEqual({
      vocalists: [
        { id: "Yui", name: "Yui", roleLabels: ["CV"] },
        { id: "Nana", name: "Nana", roleLabels: ["CV"] },
      ],
      singsFor: [],
    });
    expect(vocalPartners(songs, "Yui")).toEqual({
      vocalists: [],
      singsFor: [
        { id: "Hinata", name: "Hinata", roleLabels: ["CV"] },
        { id: "Sora", name: "Sora", roleLabels: ["CV"] },
      ],
    });
  });
});

describe("creditWordings", () => {
  it("counts works by wording in any role", () => {
    expect(
      creditWordings(
        library(
          [credit("Kei", "composer", "Kei (Lumen Works)")],
          [credit("Kei"), credit("Kei", "arranger")],
          [credit("Kei"), credit("Other", "primary", "Someone")],
        ),
        "Kei",
      ),
    ).toEqual([
      { creditedAs: null, count: 2 },
      { creditedAs: "Kei (Lumen Works)", count: 1 },
    ]);
  });
});

describe("wordingsWithoutAlias", () => {
  it("leaves out wordings that an import already matches", () => {
    expect(
      wordingsWithoutAlias(["KEI", "Kei (Lumen)", "Kei　（Lumen）", "Kei T.", "K."], "Kei", ["K."]),
    ).toEqual(["Kei (Lumen)", "Kei T."]);
  });
});
