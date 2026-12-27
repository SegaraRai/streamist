import { describe, expect, it } from "vite-plus/test";

import { resolveArtistNames } from "./artist-names.ts";

describe("artist name resolution", () => {
  it("reuses an existing artist whose name differs only in width, case or spaces", () => {
    let generated = 0;
    const resolved = resolveArtistNames(
      [{ id: "artist-existing", name: "Björk" }],
      ["  BJÖRK  "],
      () => `generated-${++generated}`,
    );

    expect(resolved.get("  BJÖRK  ")).toEqual({ id: "artist-existing", creditedAs: null });
    expect(generated).toBe(0);
  });

  it("reuses an existing artist whose name differs only in whitespace characters", () => {
    const names = ["Mai\u3000Nakahara", "Mai Nakahara"];
    const resolved = resolveArtistNames([{ id: "mai", name: "Mai  Nakahara" }], names, () => "new");
    expect(names.map((name) => resolved.get(name)?.id)).toEqual(["mai", "mai"]);
  });

  it("matches an existing artist by unique alias and keeps the tag wording as creditedAs", () => {
    let generated = 0;
    const resolved = resolveArtistNames(
      [{ id: "artist-hearts", name: "Hearts", aliases: ["Hearts / AMUSE CRAFT"] }],
      ["Hearts / AMUSE CRAFT", "Hearts"],
      () => `generated-${++generated}`,
    );

    expect(resolved.get("Hearts / AMUSE CRAFT")).toEqual({
      id: "artist-hearts",
      creditedAs: "Hearts / AMUSE CRAFT",
    });
    expect(resolved.get("Hearts")).toEqual({ id: "artist-hearts", creditedAs: null });
    expect(generated).toBe(0);
  });

  it("does not match when an alias is shared by multiple artists", () => {
    let generated = 0;
    const resolved = resolveArtistNames(
      [
        { id: "artist-1", name: "Alpha", aliases: ["Shared Alias"] },
        { id: "artist-2", name: "Beta", aliases: ["Shared Alias"] },
      ],
      ["Shared Alias"],
      () => `generated-${++generated}`,
    );

    expect(resolved.get("Shared Alias")).toEqual({ id: "generated-1", creditedAs: null });
    expect(generated).toBe(1);
  });

  it("creates one identity per distinct name, shared by names that match", () => {
    let generated = 0;
    const resolved = resolveArtistNames([], ["One", "One", "Two", "ONE"], () =>
      String(++generated),
    );

    expect([...resolved]).toEqual([
      ["One", { id: "1", creditedAs: null }],
      ["Two", { id: "2", creditedAs: null }],
      ["ONE", { id: "1", creditedAs: null }],
    ]);
  });
});
