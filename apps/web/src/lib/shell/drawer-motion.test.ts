import { describe, expect, it } from "vite-plus/test";

import { DrawerMotion } from "./drawer-motion.svelte.ts";

/** Attaches the motion's gesture and returns a function that sends it touches at an x position. */
function attach(motion: DrawerMotion, open: boolean, onOpenChange: (open: boolean) => void) {
  const listeners = new Map<string, (event: TouchEvent) => void>();
  motion.gesture({ enabled: true, open, getSize: () => 240, onOpenChange })({
    ownerDocument: { defaultView: { innerWidth: 390 } },
    addEventListener: (type: string, listener: (event: TouchEvent) => void) =>
      listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as HTMLElement);
  return (type: string, clientX: number, timeStamp: number) => {
    const touches = [{ identifier: 1, clientX, clientY: 100 }];
    listeners.get(type)?.({
      touches,
      changedTouches: touches,
      timeStamp,
      preventDefault: () => undefined,
    } as unknown as TouchEvent);
  };
}

describe("drawer motion", () => {
  it("opens and closes with the usual duration", () => {
    const motion = new DrawerMotion();
    expect(motion.visible).toBe(false);

    motion.follow(true);
    expect([motion.progress, motion.settleDuration, motion.visible]).toEqual([1, 220, true]);

    motion.follow(false);
    expect([motion.progress, motion.settleDuration, motion.visible]).toEqual([0, 220, false]);
  });

  it("stays without a transition after a reset until it is opened", () => {
    const motion = new DrawerMotion();
    motion.follow(true);
    motion.reset();
    motion.follow(false);
    expect([motion.progress, motion.settleDuration]).toEqual([0, 0]);

    motion.follow(true);
    expect([motion.progress, motion.settleDuration]).toEqual([1, 220]);
  });

  it("follows the finger, then settles with the duration of the swipe", () => {
    const motion = new DrawerMotion();
    let open = false;
    const touch = attach(motion, open, (value) => (open = value));
    touch("touchstart", 100, 0);
    touch("touchmove", 220, 120);
    motion.follow(open);
    expect([motion.progress, motion.dragging, motion.visible]).toEqual([0.5, true, true]);

    touch("touchend", 268, 160);
    motion.follow(open);
    expect(open).toBe(true);
    expect([motion.progress, motion.dragging]).toEqual([1, false]);
    expect(motion.settleDuration).toBe(90);
  });

  it("uses the usual duration again after a swipe that did not open it", () => {
    const motion = new DrawerMotion();
    let open = false;
    const touch = attach(motion, open, (value) => (open = value));
    touch("touchstart", 100, 0);
    touch("touchmove", 124, 100);
    touch("touchend", 124, 300);
    motion.follow(open);
    expect([open, motion.progress, motion.settleDuration]).toEqual([false, 0, 90]);

    motion.follow(true);
    expect(motion.settleDuration).toBe(220);
  });

  it("returns with a transition when a swipe is cancelled after a reset", () => {
    const motion = new DrawerMotion();
    motion.reset();
    const touch = attach(motion, false, () => undefined);
    touch("touchstart", 100, 0);
    touch("touchmove", 220, 120);
    touch("touchcancel", 220, 140);
    expect([motion.progress, motion.dragging, motion.settleDuration]).toEqual([0, false, 220]);
  });
});
