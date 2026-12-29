import { afterEach, expect, it, vi } from "vite-plus/test";

import { failureOf, fresh, shown } from "./load.ts";
import { OneAnswer } from "./one-answer.svelte.ts";

/** Helper that creates deferred requests resolved manually in tests. */
function requests() {
  const waiting: PromiseWithResolvers<string>[] = [];
  const ask = vi.fn((_signal: AbortSignal) => {
    const coming = Promise.withResolvers<string>();
    waiting.push(coming);
    return coming.promise;
  });
  return { waiting, ask };
}

afterEach(() => {
  vi.useRealTimers();
});

it("fetches on subscription and skips fetching when seeded with SSR data", async () => {
  const { ask, waiting } = requests();
  const answer = new OneAnswer(ask);
  expect(answer.state.status).toBe("idle");
  answer.hold();
  expect(answer.state.status).toBe("loading");
  waiting[0]!.resolve("there");
  await vi.waitFor(() => expect(fresh(answer.state)).toBe("there"));

  const { ask: other } = requests();
  const primed = new OneAnswer(other);
  primed.set("from the page");
  primed.hold();
  expect(fresh(primed.state)).toBe("from the page");
  expect(other).not.toHaveBeenCalled();
});

it("re-fetches on re-subscription while showing the cached value", async () => {
  const { ask, waiting } = requests();
  const answer = new OneAnswer(ask);
  answer.set("before");
  answer.hold()();
  expect(ask).not.toHaveBeenCalled();
  answer.hold();
  expect(shown(answer.state)).toBe("before");
  expect(fresh(answer.state)).toBeNull();
  waiting[0]!.resolve("after");
  await vi.waitFor(() => expect(fresh(answer.state)).toBe("after"));
});

it("skips re-fetching on re-subscription when invalidation is managed externally", () => {
  const { ask } = requests();
  const answer = new OneAnswer(ask, { followed: true });
  answer.set("there");
  answer.hold()();
  answer.hold()();
  expect(ask).not.toHaveBeenCalled();
  answer.outdate();
  expect(ask).not.toHaveBeenCalled();
  answer.hold();
  expect(ask).toHaveBeenCalledTimes(1);
});

it("coalesces rapid invalidations when data is cached, but fetches immediately when empty", async () => {
  vi.useFakeTimers();
  const { ask, waiting } = requests();
  const answer = new OneAnswer(ask, { pause: 1000 });
  answer.hold();
  answer.outdate();
  expect(ask).toHaveBeenCalledTimes(2);
  waiting[1]!.resolve("there");
  await vi.advanceTimersByTimeAsync(0);
  expect(fresh(answer.state)).toBe("there");

  answer.outdate();
  await vi.advanceTimersByTimeAsync(600);
  answer.outdate();
  await vi.advanceTimersByTimeAsync(600);
  expect(ask).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(400);
  expect(ask).toHaveBeenCalledTimes(3);
});

it("prefers an in-place update over an in-flight response", async () => {
  const { ask, waiting } = requests();
  const answer = new OneAnswer(ask);
  const edit = vi.fn((value: string) => `${value}, edited`);
  answer.change(edit);
  expect(edit).not.toHaveBeenCalled();
  answer.set("there");
  const reading = answer.load();
  answer.change(edit);
  waiting[0]!.resolve("from before the edit");
  await reading;
  expect(fresh(answer.state)).toBe("there, edited");
});

it("resolves on fetch failure and retains the cached value", async () => {
  const { ask, waiting } = requests();
  const answer = new OneAnswer(ask);
  answer.set("there");
  const reading = answer.load();
  waiting[0]!.reject(new Error("500"));
  await reading;
  expect(shown(answer.state)).toBe("there");
  expect(failureOf(answer.state)).not.toBeNull();
});
