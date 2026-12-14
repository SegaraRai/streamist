export type PlaylistDropEdge = "before" | "after";

export type PlaylistEntryPosition = { beforeId: string } | { afterId: string };

export function playlistDropPosition(
  entryId: string,
  targetId: string,
  edge: PlaylistDropEdge,
): PlaylistEntryPosition | null {
  if (entryId === targetId) {
    return null;
  }
  return edge === "before" ? { beforeId: targetId } : { afterId: targetId };
}
