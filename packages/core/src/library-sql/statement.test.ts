import { describe, expect, it } from "vite-plus/test";

import { libraryQueryError } from "./statement.ts";

describe("libraryQueryError", () => {
  it("accepts one SELECT or WITH statement", () => {
    expect(libraryQueryError("SELECT 1")).toBeNull();
    expect(libraryQueryError("  -- note\n with x as (select 1) select * from x;  ")).toBeNull();
    expect(libraryQueryError("SELECT ';' AS semicolon, \"a;b\" FROM [x;y] /* ; */")).toBeNull();
    expect(libraryQueryError("SELECT 'it''s; fine'")).toBeNull();
  });

  it("rejects non-read statements and multiple statements", () => {
    expect(libraryQueryError("DELETE FROM tracks")).toMatch(/SELECT or WITH/u);
    expect(libraryQueryError("PRAGMA table_list")).toMatch(/SELECT or WITH/u);
    expect(libraryQueryError("SELECT 1; DROP TABLE tracks")).toMatch(/one statement/u);
    expect(libraryQueryError("SELECT 1;;")).toMatch(/one statement/u);
    expect(libraryQueryError("  ")).toMatch(/empty/u);
    expect(libraryQueryError("SELECT 'open")).toMatch(/not closed/u);
  });

  it("rejects WITH statements containing write keywords regardless of casing or comments", () => {
    expect(libraryQueryError("WITH x AS (SELECT 1) DELETE FROM tracks")).toMatch(/only read/u);
    expect(libraryQueryError("/* a */ wItH x AS (SELECT 1) UPDATE tags SET name = 'x'")).toMatch(
      /only read/u,
    );
    expect(
      libraryQueryError("WITH x AS (SELECT 1) INSERT INTO tags SELECT 'x', 'x', 0, 0"),
    ).toMatch(/only read/u);
    expect(libraryQueryError("WITH x AS (SELECT 1) REPLACE /* c */ INTO tags VALUES (1)")).toMatch(
      /only read/u,
    );
    expect(libraryQueryError("WITH x AS (SELECT 1) SELECT * FROM x; ")).toBeNull();
  });

  it("allows write-like keywords inside function calls, identifiers, string literals, and comments", () => {
    expect(libraryQueryError("SELECT replace(title, 'a', 'b') FROM tracks")).toBeNull();
    expect(libraryQueryError("SELECT updated_at, 'DELETE FROM x' AS d FROM tracks")).toBeNull();
    expect(libraryQueryError('SELECT "update" FROM (SELECT 1 AS "update") -- DROP')).toBeNull();
  });
});
