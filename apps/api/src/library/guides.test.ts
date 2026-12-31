import { DatabaseSync } from "node:sqlite";

import { librarySqlSchema } from "@streamist/core/library-sql";
import { expect, it } from "vite-plus/test";

import { GUIDES, parseGuide, renderGuide } from "./guides.ts";

const origin = "https://music.example";

it("bundles every guide with an ID, a title and a summary", () => {
  // Guide IDs referenced by agent instructions and the `read_guide` tool description.
  expect(GUIDES.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["credits", "metadata", "queries", "streamist"]),
  );
  const credits = GUIDES.find(({ id }) => id === "credits")!;
  expect(credits.title).toBe("Crediting artists");
  expect(credits.text).toMatch(/^# Crediting artists\n/u);
  expect(new Set(GUIDES.map(({ id }) => id)).size).toBe(GUIDES.length);
});

it("parses LF and CRLF line endings and rejects incomplete guides", () => {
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

it("interpolates the SQL schema filtered by caller scopes", () => {
  const queries = GUIDES.find(({ id }) => id === "queries")!;
  const text = (scopes: string[]) => renderGuide(queries, { scopes: new Set(scopes), origin }).text;
  expect(text(["library:read"])).toContain("### tracks");
  expect(text(["library:read"])).not.toContain("### plays");
  expect(text(["library:read", "history:read"])).toContain("### plays");
  expect(text([])).not.toContain("<!--");
  expect(text([])).not.toContain("Run `streamist guide queries`");
});

it("rewrites example instance links to the caller's origin", () => {
  for (const guide of GUIDES) {
    const { text } = renderGuide(guide, { scopes: new Set(), origin });
    expect(text).not.toContain("https://streamist.example.com");
  }
  const about = GUIDES.find(({ id }) => id === "streamist")!;
  expect(renderGuide(about, { scopes: new Set(), origin }).text).toContain(
    "(https://music.example/settings#passkeys)",
  );
});

it("rejects unknown or unclosed placeholder tags", () => {
  const guide = (text: string) => () =>
    parseGuide("guides/A.md", `---\nsummary: S\n---\n\n# A\n\n${text}\n`);
  expect(guide("<!-- other -->\nx\n<!-- /other -->")).toThrow("unknown place other");
  expect(guide("<!-- library-schema -->\nx")).toThrow("unclosed place");
});

it("validates that all SQL examples execute against the library schema", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const statement of librarySqlSchema({ history: true })) {
      db.exec(statement);
    }
    const { text } = GUIDES.find(({ id }) => id === "queries")!;
    const examples = [...text.matchAll(/```sql\n(.+?)```/gsu)].map(([, sql]) => sql!);
    expect(examples.length).toBeGreaterThan(3);
    for (const sql of examples) {
      expect(() => db.prepare(sql).all(), sql).not.toThrow();
    }
  } finally {
    db.close();
  }
});
