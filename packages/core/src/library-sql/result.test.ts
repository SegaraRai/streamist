import { expect, it } from "vite-plus/test";

import { libraryQueryIdColumns } from "./result.ts";

it("names the ID columns a result can pass on", () => {
  expect(libraryQueryIdColumns(["track_id", "title", "ALBUM_ID", "id"])).toEqual([
    { column: "track_id", kind: "track" },
    { column: "ALBUM_ID", kind: "album" },
  ]);
});
