import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ScrollHold } from "./scroll-hold.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function watched(following: boolean) {
  const onrelease = vi.fn();
  const hold = new ScrollHold(onrelease);
  const scroller = new EventTarget();
  const stop = hold.watch(scroller as HTMLElement, () => following);
  return {
    hold,
    onrelease,
    stop,
    does: (type: string) => scroller.dispatchEvent(new Event(type)),
  };
}

it("holds auto-scroll during user input and releases after scrolling settles", () => {
  const { hold, onrelease, does } = watched(true);
  does("scroll");
  expect(hold.held).toBe(false);
  does("touchmove");
  vi.advanceTimersByTime(3_000);
  does("scroll");
  vi.advanceTimersByTime(3_999);
  expect(hold.held).toBe(true);
  expect(onrelease).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(hold.held).toBe(false);
  expect(onrelease).toHaveBeenCalledOnce();
});

it("uses the shorter hold duration when auto-follow is inactive", () => {
  const { onrelease, does } = watched(false);
  does("wheel");
  vi.advanceTimersByTime(600);
  expect(onrelease).toHaveBeenCalledOnce();
});

it("does not invoke onrelease after manual release or cleanup", () => {
  const { hold, onrelease, stop, does } = watched(true);
  does("wheel");
  hold.release();
  expect(hold.held).toBe(false);
  does("wheel");
  stop();
  does("wheel");
  vi.advanceTimersByTime(10_000);
  expect(onrelease).not.toHaveBeenCalled();
});
