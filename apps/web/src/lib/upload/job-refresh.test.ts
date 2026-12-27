import { describe, expect, it, vi } from "vite-plus/test";

import { JobRefreshLoop, mergeJobPage } from "./job-refresh.ts";

describe("JobRefreshLoop", () => {
  it("refreshes active jobs frequently and idle jobs less often", async () => {
    vi.useFakeTimers();
    const refresh = vi
      .fn<() => Promise<{ active: boolean }>>()
      .mockResolvedValueOnce({ active: true })
      .mockResolvedValueOnce({ active: false });
    const loop = new JobRefreshLoop(refresh);

    loop.start();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(refresh).toHaveBeenCalledTimes(2);

    loop.stop();
    vi.useRealTimers();
  });

  it("backs off polling for long-running active jobs", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue({ active: true });
    const loop = new JobRefreshLoop(refresh);

    loop.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(60_000);
    refresh.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(6);

    loop.stop();
    vi.useRealTimers();
  });

  it("uses the slower fallback interval while push notifications are active", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue({ active: true });
    let notified = true;
    const loop = new JobRefreshLoop(refresh, { isNotified: () => notified });

    loop.start();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Push notification triggers an immediate refresh via wake().
    loop.wake();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    // Resumes active polling once push notifications disconnect.
    notified = false;
    await vi.advanceTimersByTimeAsync(60_000);
    refresh.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalled();

    loop.stop();
    vi.useRealTimers();
  });

  it("never overlaps requests and coalesces wake-ups into one immediate refresh", async () => {
    vi.useFakeTimers();
    let resolveFirst: ((value: { active: boolean }) => void) | undefined;
    const refresh = vi
      .fn<() => Promise<{ active: boolean }>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue({ active: true });
    const loop = new JobRefreshLoop(refresh);

    loop.start();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    loop.wake();
    loop.wake();
    expect(refresh).toHaveBeenCalledTimes(1);
    resolveFirst?.({ active: true });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));

    loop.stop();
    vi.useRealTimers();
  });

  it("pauses network work while offline and refreshes immediately when woken", async () => {
    vi.useFakeTimers();
    let paused = true;
    const refresh = vi.fn().mockResolvedValue({ active: true });
    const loop = new JobRefreshLoop(refresh, { isPaused: () => paused });

    loop.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).not.toHaveBeenCalled();
    paused = false;
    loop.wake();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());

    loop.stop();
    vi.useRealTimers();
  });

  it("calls browser timers with the global receiver", async () => {
    let scheduled: (() => void) | undefined;
    let setCalledWithGlobalReceiver = false;
    let clearCalledWithGlobalReceiver = false;
    vi.stubGlobal("setTimeout", function browserSetTimeout(this: unknown, callback: () => void) {
      setCalledWithGlobalReceiver = this === globalThis;
      scheduled = callback;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    });
    vi.stubGlobal("clearTimeout", function browserClearTimeout(this: unknown) {
      clearCalledWithGlobalReceiver = this === globalThis;
    });

    try {
      const loop = new JobRefreshLoop(async () => ({ active: true }));
      loop.start();
      await Promise.resolve();
      await Promise.resolve();

      expect(scheduled).toBeTypeOf("function");
      expect(setCalledWithGlobalReceiver).toBe(true);
      loop.stop();
      expect(clearCalledWithGlobalReceiver).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("mergeJobPage", () => {
  const jobs = (...ids: string[]) => ids.map((id) => ({ id }));
  it("drops jobs that left the newest page and keeps the pages loaded after it", () => {
    expect(mergeJobPage(jobs("c", "b", "a"), jobs("d", "c"), false)).toEqual(jobs("d", "c"));
    expect(mergeJobPage(jobs("c", "gone", "b", "a"), jobs("d", "c", "b"), true)).toEqual(
      jobs("d", "c", "b", "a"),
    );
  });
});
