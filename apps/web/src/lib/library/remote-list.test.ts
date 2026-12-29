import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { failureOf, shown } from "#lib/loading/load.ts";

import { RemoteList, type ListStretch, type ReadStretch } from "./remote-list.svelte.ts";

const STRETCH = 100;

const NO_COUNTS = { album: 0, artist: 0, playlist: 0, track: 0 };

/** A server whose answers wait until `answer` lets them go. */
function server(total: number) {
  const state = { total, revision: 1 };
  const waiting: { offset: number; query: string | undefined; go: (fail?: boolean) => void }[] = [];
  const read = vi.fn<ReadStretch<string>>(
    ({ query }, { offset, limit }) =>
      new Promise<ListStretch<string>>((resolve, reject) => {
        const answer = {
          total: state.total,
          revision: state.revision,
          counts: { ...NO_COUNTS, track: state.total },
          items: Array.from(
            { length: Math.max(0, Math.min(limit, state.total - offset)) },
            (_, index) => `${query ?? "all"} ${String(offset + index)}`,
          ),
        };
        waiting.push({
          offset,
          query,
          go: (fail) => {
            if (fail) {
              reject(new TypeError("Failed to fetch"));
            } else {
              resolve(answer);
            }
          },
        });
      }),
  );
  /** Lets the requests under way go, and returns where they started. */
  const answer = async (fail = false) => {
    const gone = waiting.splice(0);
    for (const { go } of gone) {
      go(fail);
    }
    await vi.advanceTimersByTimeAsync(0);
    return gone.map(({ offset }) => offset);
  };
  return { state, read, answer, waiting };
}

const itemsOf = (list: RemoteList<string>) => shown(list.state)?.items ?? [];

const EVERYTHING = { kinds: ["track"] } as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("holds only the stretches that are drawn, and knows how long the list is", async () => {
  const { read, answer } = server(1_000);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  expect(list.state.status).toBe("loading");
  expect(await answer()).toEqual([0]);
  expect(itemsOf(list)).toHaveLength(1_000);
  expect(itemsOf(list)[STRETCH - 1]).toBe(`all ${String(STRETCH - 1)}`);
  expect(itemsOf(list)[STRETCH]).toBeUndefined();

  // Passing by reads nothing; staying reads what is drawn and what is near.
  list.draw(300, 310);
  list.draw(700, 710);
  await vi.advanceTimersByTimeAsync(100);
  expect(await answer()).toEqual([600, 700]);
  expect(itemsOf(list)[705]).toBe("all 705");
  expect(itemsOf(list)[305]).toBeUndefined();

  // What is held is not read again.
  list.draw(700, 710);
  await vi.advanceTimersByTimeAsync(100);
  expect(await answer()).toEqual([]);
});

it("keeps what it shows until another search answers, and drops late answers", async () => {
  const { read, answer, waiting } = server(10);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open({ kinds: ["track"], query: "a" });
  await answer();
  list.open({ kinds: ["track"], query: "ab" });
  const [late] = waiting.splice(0);
  list.open({ kinds: ["track"], query: "abc" });
  expect(list.state.status).toBe("partial");
  expect(itemsOf(list)[0]).toBe("a 0");
  await answer();
  expect(list.state.status).toBe("ready");
  late!.go();
  await vi.advanceTimersByTimeAsync(0);
  expect(itemsOf(list)[0]).toBe("abc 0");
});

it("reads what is drawn again once the library changed", async () => {
  const { state, read, answer } = server(1_000);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await answer();
  list.draw(500, 510);
  await vi.advanceTimersByTimeAsync(100);
  await answer();

  Object.assign(state, { revision: 2, total: 990 });
  list.refresh();
  expect(itemsOf(list)).toHaveLength(1_000);
  expect(await answer()).toEqual([400, 500]);
  expect(itemsOf(list)).toHaveLength(990);
  // Items may have moved, so none of the others is kept.
  expect(itemsOf(list)[0]).toBeUndefined();

  // A stretch of a newer library does not join older ones.
  state.revision = 3;
  list.draw(800, 810);
  await vi.advanceTimersByTimeAsync(100);
  await answer();
  expect(await answer()).toEqual([700, 800]);
  expect(itemsOf(list)[805]).toBe("all 805");
  expect(itemsOf(list)[505]).toBeUndefined();
});

it("does not ask again and again while the server fails, but when drawn", async () => {
  const { read, answer } = server(1_000);
  const onfail = vi.fn();
  const list = new RemoteList(read, { onfail, stretch: STRETCH });
  list.hold();
  list.open(EVERYTHING);
  await answer(true);
  expect(list.state.status).toBe("failed");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(onfail).toHaveBeenCalledTimes(1);

  list.draw(0, 10);
  await vi.advanceTimersByTimeAsync(100);
  await answer();
  expect(list.state.status).toBe("ready");
  expect(itemsOf(list)[0]).toBe("all 0");
});

it("asks for few stretches at a time while scrolling fast", async () => {
  const { read, answer, waiting } = server(5_000);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await answer();

  for (let row = 1_000; row < 5_000; row += 100) {
    list.draw(row, row + 10);
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(waiting.length).toBeLessThanOrEqual(6);
  await answer();
  await vi.advanceTimersByTimeAsync(100);
  expect(await answer()).toContain(4_900);
});

it("tries a list that failed again when it is opened again", async () => {
  const { read, answer } = server(1_000);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await answer(true);
  list.open(EVERYTHING);
  await answer();
  expect(itemsOf(list)[0]).toBe("all 0");
  list.open(EVERYTHING);
  expect(read).toHaveBeenCalledTimes(2);
});

it("stays where it is while the same items show in another light", async () => {
  const { read, answer } = server(1_000);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await answer();
  list.draw(500, 510);
  await vi.advanceTimersByTimeAsync(100);
  await answer();

  list.open({ kinds: ["track"], query: "lit" }, { stay: true });
  expect(itemsOf(list)[505]).toBe("all 505");
  expect(await answer()).toEqual([500]);
  expect(itemsOf(list)[505]).toBe("lit 505");
  // The others are read as well, and shown as they were until then.
  expect(itemsOf(list)[495]).toBe("all 495");
  expect(await answer()).toEqual([400]);
  expect(itemsOf(list)[495]).toBe("lit 495");
});

it("reads a list again that is opened after a change that nobody showed", async () => {
  const { read, answer } = server(10);
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await answer();
  list.open(EVERYTHING);
  expect(read).toHaveBeenCalledTimes(1);
  list.outdate();
  list.open(EVERYTHING);
  expect(read).toHaveBeenCalledTimes(2);
  // An effect that runs again does not ask again.
  list.open(EVERYTHING);
  expect(read).toHaveBeenCalledTimes(2);
});

it("keeps every row that is drawn until all of them are read again", async () => {
  const { state, read, waiting } = server(1_000);
  const go = async (index: number, fail = false) => {
    waiting.splice(index, 1)[0]!.go(fail);
    await vi.advanceTimersByTimeAsync(0);
  };
  const list = new RemoteList(read, { stretch: STRETCH });
  list.open(EVERYTHING);
  await go(0);
  list.draw(150, 160);
  await vi.advanceTimersByTimeAsync(100);
  await go(0);
  if (waiting.length) {
    await go(0);
  }

  Object.assign(state, { revision: 2, total: 900 });
  list.refresh();
  expect(waiting.length).toBeGreaterThan(1);
  await go(0);
  expect(itemsOf(list)).toHaveLength(1_000);
  expect(itemsOf(list)[150]).toBe("all 150");
  while (waiting.length) {
    await go(0);
  }
  expect(itemsOf(list)).toHaveLength(900);
  expect(itemsOf(list)[150]).toBe("all 150");

  // What was read stays when it cannot be read again.
  list.refresh();
  while (waiting.length) {
    await go(0, true);
  }
  expect(list.state.status).toBe("ready");
  expect(failureOf(list.state)).not.toBeNull();
  expect(itemsOf(list)[150]).toBe("all 150");
});
