export type PlaylistDropEdge = "before" | "after";

export type PlaylistTrackPosition = { beforeId: string } | { afterId: string };

export function playlistDropPosition(
  trackId: string,
  targetId: string,
  edge: PlaylistDropEdge,
): PlaylistTrackPosition | null {
  if (trackId === targetId) {
    return null;
  }
  return edge === "before" ? { beforeId: targetId } : { afterId: targetId };
}
