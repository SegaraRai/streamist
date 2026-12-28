import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ScrollHold } from "./scroll-hold.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function watched(following: boolean) {
  const onscroll = vi.fn();
  const onsettle = vi.fn();
  const hold = new ScrollHold({ onscroll, onsettle });
  const scroller = new EventTarget();
  const stop = hold.watch(scroller as HTMLElement, () => following);
  return {
    hold,
    onscroll,
    onsettle,
    stop,
    does: (type: string) => scroller.dispatchEvent(new Event(type)),
  };
}

it("reports user scrolls and settles after scrolling stops", () => {
  const { hold, onscroll, onsettle, does } = watched(true);
  does("touchmove");
  vi.advanceTimersByTime(500);
  does("scroll");
  expect(onscroll).toHaveBeenCalled();
  vi.advanceTimersByTime(599);
  expect(hold.held).toBe(true);
  expect(onsettle).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(hold.held).toBe(false);
  expect(onsettle).toHaveBeenCalledOnce();
});

it("does not report script scrolls or input that moves nothing", () => {
  const { hold, onscroll, onsettle, does } = watched(true);
  does("scroll");
  expect(hold.held).toBe(false);
  does("wheel");
  vi.advanceTimersByTime(600);
  does("scroll");
  expect(onscroll).not.toHaveBeenCalled();
  expect(onsettle).toHaveBeenCalledOnce();
});

it("does not report scrolls that began while auto-follow was inactive", () => {
  const { onscroll, onsettle, does } = watched(false);
  does("wheel");
  does("scroll");
  vi.advanceTimersByTime(600);
  expect(onscroll).not.toHaveBeenCalled();
  expect(onsettle).toHaveBeenCalledOnce();
});

it("does not invoke onsettle after manual release or cleanup", () => {
  const { hold, onsettle, stop, does } = watched(true);
  does("wheel");
  hold.release();
  expect(hold.held).toBe(false);
  does("wheel");
  stop();
  does("wheel");
  vi.advanceTimersByTime(10_000);
  expect(onsettle).not.toHaveBeenCalled();
});
