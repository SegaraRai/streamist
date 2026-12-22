import { expect, it } from "vite-plus/test";

import { bootstrapQuery, viewOfPage } from "./page-view.ts";

const page = (id: string | null, params: Record<string, string> = {}) => ({
  route: { id },
  params,
});

it("names what each page shows of the library", () => {
  const id = "0198f4ec-7bb9-7000-8000-000000000001";
  expect(viewOfPage(page("/(app)"))).toBe("home");
  expect(viewOfPage(page("/(app)/playlists/[id]", { id }))).toBe(`collection:${id}`);
  expect(viewOfPage(page("/(app)/artists/[id]/images", { id }))).toBe(`collection:${id}`);
  expect(viewOfPage(page("/(app)/upload"))).toBe("none");
});

it("reads nothing for an ID that cannot be one, nor without a page of the app", () => {
  for (const id of ["", '"', "a b", "a/b", "x".repeat(65)]) {
    expect(viewOfPage(page("/(app)/albums/[id]", { id })), id).toBe("none");
  }
  expect(viewOfPage(page(null))).toBe("none");
  expect(viewOfPage(page("/(public)/login"))).toBe("none");
});

it("asks for what the search page looks for, and only there", () => {
  const searchPage = page("/(app)/search");
  const search = new URLSearchParams({ q: "tag:Live & 夜" });
  expect(new URLSearchParams(bootstrapQuery(searchPage, search).toString()).get("q")).toBe(
    "tag:Live & 夜",
  );
  expect(bootstrapQuery(page("/(app)/albums"), search).toString()).toBe("view=albums");
  expect(bootstrapQuery(searchPage, new URLSearchParams()).toString()).toBe("view=search");
  expect(bootstrapQuery(searchPage, new URLSearchParams({ q: "x".repeat(600) })).has("q")).toBe(
    false,
  );
});
