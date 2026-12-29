import { expect, it, vi } from "vite-plus/test";

import { failureOf, fresh } from "./load.ts";
import { Loaded } from "./loaded.svelte.ts";

/** Helper that creates deferred requests resolved manually in tests. */
function requests() {
  const waiting: PromiseWithResolvers<string>[] = [];
  const request = vi.fn((_signal: AbortSignal) => {
    const coming = Promise.withResolvers<string>();
    waiting.push(coming);
    return coming.promise;
  });
  return { waiting, request };
}

it("applies only the response from the latest request", async () => {
  const { waiting, request } = requests();
  const loaded = new Loaded<string>();
  const done = vi.fn();
  expect(loaded.state.status).toBe("idle");
  const first = loaded.load(request, { done });
  const second = loaded.load(request, { done });
  expect(request.mock.calls[0]![0].aborted).toBe(true);
  waiting[1]!.resolve("second");
  waiting[0]!.resolve("first");
  await Promise.all([first, second]);
  expect(loaded.state).toEqual({ status: "ready", value: "second", refresh: null });
  expect(done.mock.calls).toEqual([["second"]]);
});

it("retains the previous value while refreshing and on refresh failure", async () => {
  const { waiting, request } = requests();
  const loaded = new Loaded("before");
  const again = loaded.load(request);
  expect(loaded.state).toEqual({
    status: "ready",
    value: "before",
    refresh: { status: "loading" },
  });
  waiting[0]!.reject(new TypeError("Failed to fetch"));
  await again;
  expect(loaded.state).toMatchObject({ status: "ready", value: "before" });
  expect(fresh(loaded.state)).toBeNull();
  expect(failureOf(loaded.state)?.error).toBeInstanceOf(TypeError);
});

it("enters failed state without a value and recovers on retry", async () => {
  const { waiting, request } = requests();
  const loaded = new Loaded("about something else");
  const done = vi.fn();
  const first = loaded.load(request, { keep: false, done });
  expect(loaded.state.status).toBe("loading");
  waiting[0]!.reject(new Error("no"));
  await first;
  expect(loaded.state.status).toBe("failed");

  loaded.retry();
  expect(loaded.state.status).toBe("loading");
  waiting[1]!.resolve("there");
  await vi.waitFor(() => expect(loaded.state.status).toBe("ready"));
  expect(done).toHaveBeenCalledExactlyOnceWith("there");
});

it("cancels in-flight requests when cleared", async () => {
  const { waiting, request } = requests();
  const loaded = new Loaded<string>();
  const coming = loaded.load(request);
  loaded.clear();
  waiting[0]!.resolve("late");
  await coming;
  expect(loaded.state.status).toBe("idle");
  loaded.retry();
  expect(request).toHaveBeenCalledTimes(1);
});
