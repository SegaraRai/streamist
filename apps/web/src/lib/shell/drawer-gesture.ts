import type { Attachment } from "svelte/attachments";

export type DrawerGestureOptions = {
  enabled: boolean;
  open: boolean;
  side?: "left" | "right";
  edgeSize?: number;
  nativeEdgeSize?: number;
  getSize: () => number;
  onStart?: () => void;
  onProgress: (progress: number, dragging: boolean) => void;
  onSettle: (open: boolean, detail: { progress: number; velocity: number }) => void;
};

export function clampDrawerProgress(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function drawerProgressFromDrag(startProgress: number, delta: number, size: number): number {
  return clampDrawerProgress(startProgress + delta / Math.max(1, size));
}

export function drawerShouldClaimDirection(open: boolean, openingDelta: number): boolean {
  return open ? openingDelta < 0 : openingDelta > 0;
}

export function isNativeGestureEdge(
  clientX: number,
  viewportWidth: number,
  edgeSize: number,
): boolean {
  return edgeSize > 0 && (clientX <= edgeSize || clientX >= viewportWidth - edgeSize);
}

export function shouldOpenDrawer(
  initiallyOpen: boolean,
  openingDistance: number,
  velocity: number,
  distanceThreshold = 72,
  projectionDuration = 160,
): boolean {
  const projectedDistance = openingDistance + velocity * projectionDuration;
  return initiallyOpen
    ? projectedDistance > -distanceThreshold
    : projectedDistance >= distanceThreshold;
}

export function drawerSettleDuration(
  progress: number,
  open: boolean,
  velocity: number,
  size: number,
): number {
  const distance = Math.abs((open ? 1 : 0) - progress) * size;
  const duration =
    Math.abs(velocity) > 0.05
      ? distance / Math.abs(velocity)
      : 220 * Math.sqrt(distance / Math.max(1, size));
  return Math.round(Math.min(260, Math.max(90, duration)));
}

/** Returns whether the touch started inside an element that handles its own horizontal swipes. */
function startsInOwnSwipe(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest("[data-sideways-swipe]") !== null
  );
}

export function drawerGesture(options: DrawerGestureOptions): Attachment<HTMLElement> {
  return (node) => {
    let touchId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startProgress = 0;
    let lastX = 0;
    let lastTime = 0;
    let velocity = 0;
    let progress = 0;
    let axis: "horizontal" | "vertical" | null = null;

    const reset = () => {
      touchId = null;
      axis = null;
      velocity = 0;
    };

    const touchFor = (touches: TouchList, identifier: number): Touch | undefined =>
      Array.from(touches).find((touch) => touch.identifier === identifier);

    const start = (event: TouchEvent) => {
      if (!options.enabled || event.touches.length !== 1) {
        return;
      }
      const touch = event.touches[0];
      if (!touch || startsInOwnSwipe(event.target)) {
        return;
      }
      const size = options.getSize();
      const edgeSize = options.edgeSize ?? 24;
      const viewportWidth =
        node.ownerDocument?.defaultView?.innerWidth ??
        (typeof window === "undefined" ? 0 : window.innerWidth);
      const distanceFromEdge =
        (options.side ?? "left") === "right" ? viewportWidth - touch.clientX : touch.clientX;
      if (
        size <= 0 ||
        isNativeGestureEdge(touch.clientX, viewportWidth, options.nativeEdgeSize ?? 0) ||
        (!options.open && distanceFromEdge > edgeSize)
      ) {
        return;
      }
      options.onStart?.();
      touchId = touch.identifier;
      startX = lastX = touch.clientX;
      startY = touch.clientY;
      lastTime = event.timeStamp;
      startProgress = options.open ? 1 : 0;
      progress = startProgress;
      axis = null;
      velocity = 0;
    };

    const move = (event: TouchEvent) => {
      if (touchId === null) {
        return;
      }
      const touch = touchFor(event.touches, touchId);
      if (!touch) {
        return;
      }
      const deltaX = touch.clientX - startX;
      const deltaY = touch.clientY - startY;
      if (!axis && Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 6) {
        axis = Math.abs(deltaX) > Math.abs(deltaY) * 1.15 ? "horizontal" : "vertical";
        const openingDelta = (options.side ?? "left") === "right" ? -deltaX : deltaX;
        if (axis === "horizontal" && !drawerShouldClaimDirection(options.open, openingDelta)) {
          reset();
          return;
        }
        if (axis === "vertical") {
          reset();
          return;
        }
      }
      if (axis !== "horizontal") {
        return;
      }
      event.preventDefault();
      const now = event.timeStamp;
      const elapsed = Math.max(1, now - lastTime);
      const direction = (options.side ?? "left") === "right" ? -1 : 1;
      const instantVelocity = ((touch.clientX - lastX) / elapsed) * direction;
      velocity = velocity === 0 ? instantVelocity : velocity * 0.4 + instantVelocity * 0.6;
      lastX = touch.clientX;
      lastTime = now;
      progress = drawerProgressFromDrag(startProgress, deltaX * direction, options.getSize());
      options.onProgress(progress, true);
    };

    const end = (event: TouchEvent) => {
      if (touchId === null) {
        return;
      }
      const touch = touchFor(event.changedTouches, touchId);
      if (touch && axis === "horizontal") {
        const direction = (options.side ?? "left") === "right" ? -1 : 1;
        progress = drawerProgressFromDrag(
          startProgress,
          (touch.clientX - startX) * direction,
          options.getSize(),
        );
        const elapsed = Math.max(1, event.timeStamp - lastTime);
        const endDistance = (touch.clientX - lastX) * direction;
        if (elapsed >= 80) {
          velocity = 0;
        } else if (Math.abs(endDistance) >= 0.5) {
          velocity = endDistance / elapsed;
        }
        const openingDistance = (touch.clientX - startX) * direction;
        const open = shouldOpenDrawer(options.open, openingDistance, velocity);
        options.onProgress(open ? 1 : 0, false);
        options.onSettle(open, { progress, velocity });
      }
      reset();
    };

    const cancel = () => {
      if (touchId !== null && axis === "horizontal") {
        options.onProgress(options.open ? 1 : 0, false);
      }
      reset();
    };

    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", move, { passive: false });
    node.addEventListener("touchend", end, { passive: true });
    node.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", cancel);
    };
  };
}
