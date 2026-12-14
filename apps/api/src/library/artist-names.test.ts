import { describe, expect, it } from "vite-plus/test";

import { resolveArtistNames } from "./artist-names.ts";

describe("artist name resolution", () => {
  it("keeps album and track performers distinct for compilations", () => {
    let id = 0;
    const result = resolveArtistNames([], ["LiSA", "Aimer"], "Various Artists", () => String(++id));
    expect(result.primaryArtistId).toBe(result.artistIds.get("Various Artists"));
    expect(result.artistIds.get("LiSA")).not.toBe(result.primaryArtistId);
    expect(result.artistIds.size).toBe(3);
  });

  it("reuses normalized performers", () => {
    let generated = 0;
    const resolved = resolveArtistNames(
      [{ id: "artist-existing", name: "Björk" }],
      ["  BJÖRK  "],
      null,
      () => `generated-${++generated}`,
    );

    expect(resolved.artistIds.get("  BJÖRK  ")).toBe("artist-existing");
    expect(resolved.primaryArtistId).toBe("artist-existing");
    expect(generated).toBe(0);
  });

  it("creates stable identities once per distinct planned artist", () => {
    let generated = 0;
    const resolved = resolveArtistNames([], ["One", "One", "Two"], null, () => String(++generated));

    expect([...resolved.artistIds.values()]).toEqual(["1", "2"]);
    expect(resolved.primaryArtistId).toBe("1");
  });
});
