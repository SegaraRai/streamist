import { expect, it } from "vite-plus/test";

import { offlineTarget } from "./offline-page.ts";

it.each([
  ["/albums/a?disc=2", "/albums/a?disc=2"],
  ["//evil.example/albums", "/"],
  ["/\\evil.example/albums", "/"],
  ["https://evil.example/", "/"],
  ["/offline?to=/offline", "/"],
])("opens %s as %s", (to, expected) => {
  expect(offlineTarget(new URLSearchParams({ to }), "https://music.example")).toBe(expected);
});
