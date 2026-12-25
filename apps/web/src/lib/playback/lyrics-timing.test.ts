import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { timeLines } from "./lyrics-timing.ts";

const lines = [1000, 1300, 1500, 5000].map((startMs) => ({
  startMs,
  text: "",
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("tells of each line when it starts, between two reports of the position", () => {
  const onstart = vi.fn();
  timeLines(lines, 900, 0, onstart);
  vi.advanceTimersByTime(99);
  expect(onstart).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onstart.mock.calls).toEqual([[100]]);
  vi.advanceTimersByTime(500);
  expect(onstart.mock.calls).toEqual([[100], [400], [600]]);
});

it("does not run on for long when no position is reported, as while buffering", () => {
  const onstart = vi.fn();
  timeLines(lines, 1500, 0, onstart);
  vi.advanceTimersByTime(10_000);
  expect(onstart).not.toHaveBeenCalled();
});

it("goes on from the line it had reached, and stops", () => {
  const onstart = vi.fn();
  const stop = timeLines(lines, 900, 100, onstart);
  vi.advanceTimersByTime(300);
  expect(onstart.mock.calls).toEqual([[400]]);
  stop();
  vi.advanceTimersByTime(1000);
  expect(onstart).toHaveBeenCalledTimes(1);
});
