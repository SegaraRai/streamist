import { expect, it } from "vite-plus/test";

import { GUIDES, parseGuide } from "./guides.ts";

it("bundles every guide with an ID, a title and a summary", () => {
  expect(GUIDES.map(({ id }) => id)).toContain("credits");
  const credits = GUIDES.find(({ id }) => id === "credits")!;
  expect(credits.title).toBe("Crediting artists");
  expect(credits.text).toMatch(/^# Crediting artists\n/u);
  expect(new Set(GUIDES.map(({ id }) => id)).size).toBe(GUIDES.length);
});

it("reads files with either line ending and refuses incomplete ones", () => {
  const source = "---\nsummary: What it is for.\n---\n\n# Title\n\nText\n";
  const guide = {
    id: "release-dates",
    title: "Title",
    summary: "What it is for.",
    text: "# Title\n\nText\n",
  };
  expect(parseGuide("guides/RELEASE-DATES.md", source)).toEqual(guide);
  expect(parseGuide("guides/RELEASE-DATES.md", source.replaceAll("\n", "\r\n"))).toEqual(guide);
  expect(() => parseGuide("guides/A.md", "# Title\n")).toThrow("A.md needs a summary");
  expect(() => parseGuide("guides/A.md", "---\nsummary: S\n---\n\nText\n")).toThrow("a heading");
});
