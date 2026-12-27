import { GuideSchema, type Guide } from "@streamist/core/guidance";

/** Every file in `guides/`, bundled so that an instance serves the guides of its own version. */
const files = import.meta.glob<string>("../../../../guides/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Reads a guide: its ID is the file name, its title the first heading, its summary the front matter. */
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
  return parsed.data;
}

export const GUIDES: readonly Guide[] = Object.entries(files)
  .map(([path, source]) => parseGuide(path, source))
  .toSorted((left, right) => (left.id < right.id ? -1 : 1));
