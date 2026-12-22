import { expect, it } from "vite-plus/test";

import { bootstrapQuery, viewOfPage } from "./page-view.ts";

it("names what each page shows of the library", () => {
  expect(viewOfPage("/")).toBe("home");
  expect(viewOfPage("/albums/")).toBe("albums");
  expect(viewOfPage("/playlists/0198f4ec-7bb9-7000-8000-000000000001")).toBe(
    "collection:0198f4ec-7bb9-7000-8000-000000000001",
  );
  expect(viewOfPage("/artists/0198f4ec/images")).toBe("collection:0198f4ec");
  expect(viewOfPage("/settings")).toBe("settings");
  expect(viewOfPage("/now-playing")).toBe("now-playing");
  expect(viewOfPage("/upload")).toBe("none");
  expect(viewOfPage("/albums/%22/x")).toBe("none");
});

it("asks for what the search page looks for, and only there", () => {
  const search = new URLSearchParams({ q: "tag:Live & 夜" });
  expect(new URLSearchParams(bootstrapQuery("/search", search).toString()).get("q")).toBe(
    "tag:Live & 夜",
  );
  expect(bootstrapQuery("/albums", search).toString()).toBe("view=albums");
  expect(bootstrapQuery("/search", new URLSearchParams()).toString()).toBe("view=search");
  expect(bootstrapQuery("/search", new URLSearchParams({ q: "x".repeat(600) })).has("q")).toBe(
    false,
  );
});
