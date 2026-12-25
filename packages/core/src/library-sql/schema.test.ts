import { describe, expect, it } from "vite-plus/test";

import { librarySqlSchema, librarySqlSchemaDescription, librarySqlVersion } from "./schema.ts";
import { LIBRARY_SQL_TABLES } from "./tables.ts";

describe("library SQL schema", () => {
  it("describes the views instead of the tables behind them", () => {
    const description = librarySqlSchemaDescription();
    expect(description).toContain("tracks(id,");
    expect(description).toContain("track_tags(track_id");
    expect(description).not.toContain("track_rows");
    expect(librarySqlSchema().at(-1)).toMatch(/^CREATE VIEW track_tags/u);
  });

  it("names the version of the tables by the statements that create them", () => {
    const version = librarySqlVersion();
    expect(librarySqlVersion()).toBe(version);
    const [artists] = LIBRARY_SQL_TABLES;
    const columns = artists.columns as unknown as { name: string; type: string }[];
    columns.push({ name: "added", type: "TEXT" });
    try {
      expect(librarySqlVersion()).not.toBe(version);
    } finally {
      columns.pop();
    }
    expect(librarySqlVersion()).toBe(version);
  });
});
