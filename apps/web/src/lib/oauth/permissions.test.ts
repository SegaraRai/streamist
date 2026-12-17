import { expect, it } from "vite-plus/test";

import { grantAreas, grantLevel, permissions } from "./permissions.ts";

const every = Object.keys(permissions);

it("names how far a grant reaches in a word", () => {
  expect(grantLevel(every)).toBe("full");
  expect(grantLevel(["library:read", "signins:read"])).toBe("read");
  expect(grantLevel(["library:read", "playback"])).toBe("partial");
  expect(grantLevel([])).toBe("partial");
});

it("groups scopes into the areas they reach, in a fixed order", () => {
  const areas = grantAreas(["playback", "uploads", "library:read", "future:scope"]);
  expect(areas.map(({ id }) => id)).toEqual(["library", "playback"]);
  expect(areas[0]?.abilities).toHaveLength(2);
  expect(grantAreas(every).map(({ id }) => id)).toEqual([
    "library",
    "playback",
    "members",
    "signins",
    "account",
  ]);
});
