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

    expect(resolved.get("  BJÖRK  ")).toBe("artist-existing");
    expect(generated).toBe(0);
  });

  it("creates one identity per distinct name, shared by names that match", () => {
    let generated = 0;
    const resolved = resolveArtistNames([], ["One", "One", "Two", "ONE"], () =>
      String(++generated),
    );

    expect([...resolved]).toEqual([
      ["One", "1"],
      ["Two", "2"],
      ["ONE", "1"],
    ]);
  });
});
