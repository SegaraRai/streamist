import { expect, it, vi } from "vite-plus/test";

import { Answer } from "./answer.svelte.ts";

/** Answers that wait until they are let go. */
function setup() {
  const waiting = new Map<string, PromiseWithResolvers<string>>();
  const ask = vi.fn((about: string) => {
    const coming = Promise.withResolvers<string>();
    waiting.set(about, coming);
    return coming.promise;
  });
  return {
    waiting,
    ask,
    answer: new Answer(ask),
  };
}

it("drops an answer that another subject has outrun", async () => {
  const { waiting, answer } = setup();
  const first = answer.about("a");
  const second = answer.about("b");
  waiting.get("b")!.resolve("about b");
  waiting.get("a")!.resolve("about a");
  await Promise.all([first, second]);
  expect(answer.value).toBe("about b");

  // What was known of the last subject does not show for the next.
  void answer.about("c");
  expect(answer.value).toBeNull();
});

it("asks nothing without a subject, and tells of a failure until the next one", async () => {
  const { waiting, ask, answer } = setup();
  await answer.about(null);
  expect(ask).not.toHaveBeenCalled();

  const failed = answer.about("a");
  waiting.get("a")!.reject(new TypeError("Failed to fetch"));
  await failed;
  expect(answer.failure).toBeInstanceOf(TypeError);
  await answer.about(null);
  expect(answer.failure).toBeNull();
});
