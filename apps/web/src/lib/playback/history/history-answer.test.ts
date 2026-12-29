import type { PlaySummary } from "@streamist/core/playback";
import { expect, it, vi } from "vite-plus/test";

import { failureOf, fresh, shown } from "#lib/loading/load.ts";

import { PlaybackHistory, type Plays } from "./history-answer.ts";

const page = (ids: readonly string[], nextCursor: string | null): Plays => ({
  plays: ids.map((playId) => ({ playId }) as unknown as PlaySummary),
  nextCursor,
});

const idsOf = (history: PlaybackHistory) => shown(history.state)?.plays.map(({ playId }) => playId);

it("reads on page by page, and starts with the first when it is shown again", async () => {
  const read = vi.fn((cursor: string | null) =>
    Promise.resolve(cursor === null ? page(["c", "b"], "2") : page(["a"], null)),
  );
  const history = new PlaybackHistory(read);
  history.prime(page(["b"], "1"));
  expect(idsOf(history)).toEqual(["b"]);
  // This device may have plays to send yet.
  const leave = history.hold();
  await vi.waitFor(() => expect(fresh(history.state)).not.toBeNull());
  expect(idsOf(history)).toEqual(["c", "b"]);
  expect(await history.more()).toBe(true);
  expect(idsOf(history)).toEqual(["c", "b", "a"]);
  expect(await history.more()).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);

  leave();
  expect(idsOf(history)).toEqual(["c", "b"]);
  history.hold();
  expect(read).toHaveBeenLastCalledWith(null);
});

it("tries the page again that could not be read", async () => {
  const read = vi
    .fn<(cursor: string | null) => Promise<Plays>>()
    .mockResolvedValueOnce(page(["b"], "1"))
    .mockRejectedValueOnce(new Error("500"))
    .mockResolvedValueOnce(page(["a"], null));
  const history = new PlaybackHistory(read);
  await history.load();
  expect(await history.more()).toBe(false);
  expect(idsOf(history)).toEqual(["b"]);
  expect(failureOf(history.state)).not.toBeNull();
  history.retry();
  await vi.waitFor(() => expect(idsOf(history)).toEqual(["b", "a"]));
  expect(read).toHaveBeenLastCalledWith("1");
});
