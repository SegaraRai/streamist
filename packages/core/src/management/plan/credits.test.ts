import { describe, expect, it } from "vite-plus/test";

import { replaceCredits } from "./credits.ts";

interface Credit {
  artistId: string;
  role: string;
  roleLabel?: string;
  creditedAs?: string | null;
  leadingJoin?: string;
}

const credit = (artistId: string, fields: Partial<Credit> = {}): Credit => ({
  artistId,
  role: "primary",
  ...fields,
});

/** Moves the credits of "source" to "target", worded by the name of the source. */
const merge = (...credits: Credit[]) =>
  replaceCredits(credits, (entry) =>
    entry.artistId === "source"
      ? [
          {
            ...entry,
            artistId: "target",
            creditedAs: entry.creditedAs ?? "Source",
          },
        ]
      : null,
  );

describe("replaceCredits", () => {
  it("joins an artist's existing credit in the same role, in either order", () => {
    expect(merge(credit("target"), credit("source", { leadingJoin: " / " }))).toEqual([
      credit("target", { creditedAs: "Source" }),
    ]);
    expect(
      merge(
        credit("other"),
        credit("source", { leadingJoin: " & " }),
        credit("target", { leadingJoin: " / " }),
      ),
    ).toEqual([credit("other"), credit("target", { creditedAs: "Source", leadingJoin: " & " })]);
  });

  it("keeps the wording of the earlier credit when both have one", () => {
    expect(merge(credit("target", { creditedAs: "T." }), credit("source"))).toEqual([
      credit("target", { creditedAs: "T." }),
    ]);
  });

  it("keeps credits in other roles", () => {
    const composer = credit("target", { role: "composer" });
    const strings = credit("target", { role: "arranger", roleLabel: "Strings" });
    expect(
      merge(composer, strings, credit("source"), credit("source", { role: "arranger" })),
    ).toEqual([
      composer,
      strings,
      credit("target", { creditedAs: "Source" }),
      credit("target", { role: "arranger", creditedAs: "Source" }),
    ]);
  });

  it("keeps wordings that one artist already had", () => {
    const other = [credit("other"), credit("other", { creditedAs: "O." })];
    expect(merge(...other, credit("source"), credit("source", { creditedAs: "S." }))).toEqual([
      ...other,
      credit("target", { creditedAs: "Source" }),
      credit("target", { creditedAs: "S." }),
    ]);
  });
});
