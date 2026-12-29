import { expect, it, vi } from "vite-plus/test";

import { Turns, rest } from "./turns.svelte.ts";

it("tracks requests within the same turn together and ignores earlier turns", async () => {
  const onfail = vi.fn();
  const turns = new Turns(onfail);
  const late = Promise.withResolvers<string>();
  const lateFailure = Promise.withResolvers<string>();
  const taken: string[] = [];
  const take = (answer: string) => {
    taken.push(answer);
  };
  const outrun = [turns.ask(() => late.promise, take), turns.ask(() => lateFailure.promise, take)];
  turns.start();
  expect(turns.underWay).toBe(0);
  const own = [turns.ask(async () => "a", take), turns.ask(async () => "b", take)];
  expect(turns.underWay).toBe(2);
  late.resolve("late");
  lateFailure.reject(new Error("late"));
  await Promise.all([...outrun, ...own]);
  expect(taken).toEqual(["a", "b"]);
  expect(turns.failed).toBe(false);
  expect(onfail).not.toHaveBeenCalled();
});

it("retains error state until a subsequent request succeeds", async () => {
  const onfail = vi.fn();
  const turns = new Turns(onfail);
  const failure = new Error("no");
  await turns.ask(() => Promise.reject(failure), vi.fn());
  expect(turns.reading).toEqual({ status: "failed", error: failure });
  expect(onfail).toHaveBeenCalledExactlyOnceWith(failure);
  await turns.ask(async () => "yes", vi.fn());
  expect(turns.failed).toBe(false);
});

it("tracks whether the current value has been invalidated", async () => {
  const turns = new Turns();
  const refresh = () => {
    const state = turns.stateOf("value");
    return state.status === "ready" ? (state.refresh?.status ?? null) : undefined;
  };
  expect(refresh()).toBe("due");
  await turns.ask(async () => 1, vi.fn());
  expect(refresh()).toBeNull();
  turns.outdate();
  expect(refresh()).toBe("due");

  turns.start();
  const coming = turns.ask(async () => 2, vi.fn());
  expect(refresh()).toBe("loading");
  turns.outdate();
  await coming;
  expect(refresh()).toBe("due");
  turns.settle();
  expect(refresh()).toBeNull();
});

it("aborts the delay timer when a new turn starts", async () => {
  const turns = new Turns();
  const request = vi.fn(async () => "typed");
  const taken = vi.fn();
  const ask = () =>
    turns.ask(async (signal) => {
      await rest(5, signal);
      return request();
    }, taken);
  const first = ask();
  turns.start();
  await Promise.all([first, ask()]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(taken).toHaveBeenCalledExactlyOnceWith("typed");
});
