import { parseLibraryQuery } from "@streamist/core/library";
import { describe, expect, it } from "vite-plus/test";

import { searchPath, tagQuery } from "./tag-search.ts";

describe("tagQuery", () => {
  it("round-trips through the query parser", () => {
    for (const name of ["BGM", "off vocal", "R-18"]) {
      expect(parseLibraryQuery(tagQuery(name)).includeTags).toEqual([name.toLowerCase()]);
    }
  });

  it("builds an encoded search path", () => {
    expect(searchPath('tag:"off vocal"')).toBe("/search?q=tag%3A%22off%20vocal%22");
  });
});
