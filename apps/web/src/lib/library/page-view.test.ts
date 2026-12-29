import { expect, it } from "vite-plus/test";

import { bootstrapQuery, viewOfPage } from "./page-view.ts";

const page = (id: string | null, params: Record<string, string> = {}) => ({
  route: { id },
  params,
});

const orders = { albumOrder: "added", playlistOrder: "title" } as const;

it("maps app routes to their corresponding library views", () => {
  const id = "0198f4ec-7bb9-7000-8000-000000000001";
  expect(viewOfPage(page("/(app)"))).toBe("home");
  expect(viewOfPage(page("/(app)/playlists/[id]", { id }))).toBe(`collection:${id}`);
  expect(viewOfPage(page("/(app)/artists/[id]/images", { id }))).toBe(`collection:${id}`);
  expect(viewOfPage(page("/(app)/upload"))).toBe("none");
});

it("returns none for invalid IDs or non-app routes", () => {
  for (const id of ["", '"', "a b", "a/b", "x".repeat(65)]) {
    expect(viewOfPage(page("/(app)/albums/[id]", { id })), id).toBe("none");
  }
  expect(viewOfPage(page(null))).toBe("none");
  expect(viewOfPage(page("/(public)/login"))).toBe("none");
});

it("includes search query parameters only on the search page", () => {
  const searchPage = page("/(app)/search");
  const search = new URLSearchParams({ q: "tag:Live & 夜" });
  expect(new URLSearchParams(bootstrapQuery(searchPage, search, orders).toString()).get("q")).toBe(
    "tag:Live & 夜",
  );
  expect(bootstrapQuery(page("/(app)/albums"), search, orders).toString()).toBe("view=albums");
  expect(bootstrapQuery(searchPage, new URLSearchParams(), orders).toString()).toBe("view=search");
  expect(
    bootstrapQuery(searchPage, new URLSearchParams({ q: "x".repeat(600) }), orders).has("q"),
  ).toBe(false);
});

it("asks for the chosen order only on the page it belongs to, unless it is the default", () => {
  const none = new URLSearchParams();
  const chosen = { albumOrder: "-released", playlistOrder: "recent" } as const;
  const query = (route: string) => bootstrapQuery(page(route), none, chosen).toString();
  expect(query("/(app)/albums")).toBe("view=albums&order=-released");
  expect(query("/(app)/playlists")).toBe("view=playlists&order=recent");
  expect(query("/(app)/artists")).toBe("view=artists");
  expect(bootstrapQuery(page("/(app)/playlists"), none, orders).toString()).toBe("view=playlists");
});
