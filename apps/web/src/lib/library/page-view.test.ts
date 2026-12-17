import { expect, it } from "vite-plus/test";

import { viewOfPage } from "./page-view.ts";

it("names what each page shows of the library", () => {
  expect(viewOfPage("/")).toBe("home");
  expect(viewOfPage("/albums/")).toBe("albums");
  expect(viewOfPage("/playlists/0198f4ec-7bb9-7000-8000-000000000001")).toBe(
    "collection:0198f4ec-7bb9-7000-8000-000000000001",
  );
  expect(viewOfPage("/artists/0198f4ec/images")).toBe("collection:0198f4ec");
  expect(viewOfPage("/settings")).toBe("none");
  expect(viewOfPage("/albums/%22/x")).toBe("none");
});
