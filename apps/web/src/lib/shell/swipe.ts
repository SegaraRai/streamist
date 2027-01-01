export type VerticalSwipeDirection = "down" | "up";

export type SwipeAxis = "horizontal" | "vertical";

/** Returns which way a finger moves, or null while it has not moved far enough to tell. */
export function swipeAxis(deltaX: number, deltaY: number): SwipeAxis | null {
  if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 6) {
    return null;
  }
  return Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? "horizontal" : "vertical";
}

export function isVerticalSwipe(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  direction: VerticalSwipeDirection,
  threshold: number,
): boolean {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const directedDistance = direction === "down" ? deltaY : -deltaY;
  return directedDistance >= threshold && directedDistance > Math.abs(deltaX) * 1.25;
}
