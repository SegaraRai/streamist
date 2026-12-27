import { expect, it } from "vite-plus/test";

import { libraryQueryIdColumns } from "./result.ts";

it("identifies typed entity ID columns from query column names", () => {
  expect(libraryQueryIdColumns(["track_id", "title", "ALBUM_ID", "id"])).toEqual([
    { column: "track_id", kind: "track" },
    { column: "ALBUM_ID", kind: "album" },
  ]);
});
