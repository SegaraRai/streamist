import { GuideSchema, type Guide } from "@streamist/core/guidance";
import { librarySqlSchemaMarkdown } from "@streamist/core/library-sql";

/** All markdown files in `guides/`, bundled at build time so each instance serves its own version's guides. */
const files = import.meta.glob<string>("../../../../guides/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Dynamic guide sections keyed by placeholder name, generated from the current release and caller scopes. */
const GENERATED: Record<string, (scopes: ReadonlySet<string>) => string> = {
  "library-schema": (scopes) =>
    librarySqlSchemaMarkdown({
      history: scopes.has("history:read"),
    }),
};

/** Matches a placeholder block (`<!-- name -->...<!-- /name -->`) to replace with generated content. */
const PLACE = /<!-- ([a-z-]+) -->.*?<!-- \/\1 -->/gsu;

/** Placeholder origin in guide links, rewritten to the instance's origin at render time. */
const EXAMPLE_INSTANCE = "https://streamist.example.com/";

/**
 * Replaces placeholder blocks in a guide with generated content filtered by `scopes`, and rewrites
 * example instance links to `origin`.
 */
export function renderGuide(
  guide: Guide,
  {
    scopes,
    origin,
  }: {
    scopes: ReadonlySet<string>;
    origin: string;
  },
): Guide {
  return {
    ...guide,
    text: guide.text
      .replaceAll(PLACE, (_, name: string) => GENERATED[name]!(scopes))
      .replaceAll(EXAMPLE_INSTANCE, () => new URL("/", origin).href),
  };
}

/** Parses a guide file into a `Guide` (ID from filename, title from first `#` heading, summary from front matter). */
export function parseGuide(path: string, source: string): Guide {
  const file = path.split("/").at(-1)!;
  const [, summary, text] =
    /^---\nsummary: ([^\n]+)\n---\n+(.+)$/su.exec(source.replaceAll("\r\n", "\n")) ?? [];
  const parsed = GuideSchema.safeParse({
    id: file.replace(/\.md$/u, "").toLowerCase(),
    title: text && /^# (.+)$/mu.exec(text)?.[1],
    summary,
    text,
  });
  if (!parsed.success) {
    throw new Error(`${file} needs a summary in its front matter and a heading`);
  }
  const names = [...parsed.data.text.matchAll(PLACE)].map(([, name]) => name!);
  const unknown = names.find((name) => !Object.hasOwn(GENERATED, name));
  if (unknown) {
    throw new Error(`${file} has the unknown place ${unknown}`);
  }
  if (parsed.data.text.replaceAll(PLACE, "").includes("<!--")) {
    throw new Error(`${file} has an unclosed place`);
  }
  return parsed.data;
}

export const GUIDES: readonly Guide[] = Object.entries(files)
  .map(([path, source]) => parseGuide(path, source))
  .toSorted((left, right) => (left.id < right.id ? -1 : 1));
