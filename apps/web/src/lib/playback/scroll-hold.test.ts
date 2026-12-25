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

it("holds from what the user does until the scrolling it caused is over", () => {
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

it("holds only briefly for a scroll that brings it into view", () => {
  const { onrelease, does } = watched(false);
  does("wheel");
  vi.advanceTimersByTime(600);
  expect(onrelease).toHaveBeenCalledOnce();
});

it("does not call back once it is released or no longer watched", () => {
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
