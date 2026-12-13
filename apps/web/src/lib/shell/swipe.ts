export type VerticalSwipeDirection = "down" | "up";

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
