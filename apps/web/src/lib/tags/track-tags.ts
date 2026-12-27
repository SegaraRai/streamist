import type { TagView, Track } from "@streamist/client";

/** Returns deduplicated effective tags for a track: album tags followed by track-specific tags. */
export function effectiveTags({ tags = [], albumTags = [] }: Track): TagView[] {
  return [...new Map([...albumTags, ...tags].map((tag) => [tag.id, tag])).values()];
}
