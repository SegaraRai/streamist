import type { TagView, Track } from "@streamist/client";

/** The tags in effect on a track: those of its album, then its own, each once. */
export function effectiveTags({ tags = [], albumTags = [] }: Track): TagView[] {
  return [...new Map([...albumTags, ...tags].map((tag) => [tag.id, tag])).values()];
}
