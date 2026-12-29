import type { Attachment } from "svelte/attachments";

import {
  drawerGesture,
  drawerSettleDuration,
  type DrawerGestureOptions,
} from "./drawer-gesture.ts";

const SETTLE_MILLIS = 220;

/** Width in pixels of the screen edges that browsers use for their own back and forward gestures. */
const NATIVE_GESTURE_EDGE_SIZE = 24;

/**
 * How far a side panel is open while it opens, closes, or follows a finger. Whether it is open is
 * kept by its owner, which reports it to `follow`.
 */
export class DrawerMotion {
  /** From 0 (closed) to 1 (open). */
  progress = $state(0);
  dragging = $state(false);
  /** Duration in milliseconds of the transition to `progress`. */
  settleDuration = $state(SETTLE_MILLIS);

  #open = false;

  /** Whether any part of the panel is in view, or is about to be. */
  get visible(): boolean {
    return this.dragging || this.progress > 0;
  }

  /** Moves the panel to where it belongs after it was opened or closed other than by a swipe. */
  follow(open: boolean): void {
    if (open !== this.#open) {
      this.#open = open;
      this.settleDuration = SETTLE_MILLIS;
    }
    if (!this.dragging) {
      this.progress = open ? 1 : 0;
    }
  }

  /** Closes the panel without a transition, also for when the layout makes it a drawer again. */
  reset(): void {
    this.#open = false;
    this.dragging = false;
    this.progress = 0;
    this.settleDuration = 0;
  }

  /** Lets a swipe that starts anywhere on the element open and close the panel. */
  gesture({
    onOpenChange,
    ...options
  }: Pick<DrawerGestureOptions, "enabled" | "open" | "side" | "getSize" | "onStart"> & {
    onOpenChange: (open: boolean) => void;
  }): Attachment<HTMLElement> {
    return drawerGesture({
      ...options,
      edgeSize: Number.POSITIVE_INFINITY,
      nativeEdgeSize: NATIVE_GESTURE_EDGE_SIZE,
      onProgress: (progress, dragging) => {
        this.progress = progress;
        this.dragging = dragging;
        // Applies when the swipe is cancelled; `onSettle` replaces it otherwise.
        this.settleDuration = SETTLE_MILLIS;
      },
      onSettle: (open, { progress, velocity }) => {
        this.settleDuration = drawerSettleDuration(progress, open, velocity, options.getSize());
        // `follow` must not take this for another way of opening, and replace the duration.
        this.#open = open;
        onOpenChange(open);
      },
    });
  }
}
