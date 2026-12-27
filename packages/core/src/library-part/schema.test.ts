import { expect, it } from "vite-plus/test";

import { LibraryViewSchema, type LibraryView } from "./schema.ts";

const accepts = (view: unknown) => LibraryViewSchema.safeParse(view).success;

it("accepts page views and collection:<id> views and rejects invalid strings", () => {
  for (const view of [
    "home",
    "now-playing",
    "none",
    "collection:0198f4ec-7bb9-7000-8000-000000000001",
    `collection:${"a".repeat(64)}`,
  ] satisfies LibraryView[]) {
    expect(accepts(view), view).toBe(true);
  }
  for (const view of [
    "",
    "Home",
    "home ",
    "album",
    "collection:",
    "collection:a b",
    "collection:a/b",
    "collection:a\n",
    "xcollection:a",
    `collection:${"a".repeat(65)}`,
    null,
  ]) {
    expect(accepts(view), String(view)).toBe(false);
  }
});
