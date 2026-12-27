import { describe, expect, it } from "vite-plus/test";

import { librarySqlSchema, librarySqlSchemaMarkdown, librarySqlVersion } from "./schema.ts";
import { LIBRARY_SQL_TABLES } from "./tables.ts";

describe("library SQL schema", () => {
  it("describes the views instead of the tables behind them", () => {
    const description = librarySqlSchemaMarkdown();
    expect(description).toContain("### tracks\n\n`id`,");
    expect(description).toContain("### track_tags\n\n`track_id`");
    expect(description).not.toContain("track_rows");
    expect(librarySqlSchema().at(-1)).toMatch(/^CREATE VIEW track_tags/u);
  });

  it("describes the history tables only to those who may read them", () => {
    expect(librarySqlSchemaMarkdown({ history: true })).toContain("### plays");
    const without = librarySqlSchemaMarkdown();
    expect(without).not.toContain("### plays");
    expect(without).toContain("`plays` and `track_plays`, which need the permission");
  });

  it("derives the schema version hash from the DDL statements", () => {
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
