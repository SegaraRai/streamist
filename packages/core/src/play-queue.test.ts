import { describe, expect, it } from "vite-plus/test";

import {
  clearUpcoming,
  currentEntry,
  enqueueTracks,
  moveEntry,
  nextEntry,
  previousEntry,
  queueFromWire,
  queueToWire,
  removeEntries,
  removeTracks,
  setQueueShuffle,
  skipToEntry,
  startQueue,
  wireCurrentTrackId,
  type PlayQueue,
} from "./play-queue.ts";
import type { TrackId } from "./primitives.ts";

const ids = (...names: string[]) => names as TrackId[];
const tracks = (queue: PlayQueue) => queue.entries.map(({ trackId }) => trackId);
const now = (queue: PlayQueue) => currentEntry(queue)?.trackId;

/** A random source that always picks the last candidate, so a shuffle reverses. */
const reverse = () => 0.999;

describe("starting a context", () => {
  it("plays from the clicked track on, with the earlier tracks behind it", () => {
    const queue = startQueue(ids("a", "b", "c", "d"), 2, { shuffle: false });
    expect(now(queue)).toBe("c");
    expect(now(nextEntry(queue, { repeat: "off", shuffle: false }).queue)).toBe("d");
    expect(now(previousEntry(queue) as PlayQueue)).toBe("b");
  });

  it("plays the clicked track first when shuffled", () => {
    const queue = startQueue(ids("a", "b", "c", "d"), 1, { shuffle: true, random: reverse });
    expect(now(queue)).toBe("b");
    expect(queue.current).toBe(0);
    expect(new Set(tracks(queue))).toEqual(new Set(["a", "b", "c", "d"]));
  });
});

describe("the end of the queue", () => {
  it("stops at the first track with repeat off", () => {
    const queue = startQueue(ids("a", "b"), 1, { shuffle: false });
    const { queue: next, ended } = nextEntry(queue, { repeat: "off", shuffle: false });
    expect(ended).toBe(true);
    expect(now(next)).toBe("a");
    expect(tracks(next)).toEqual(["a", "b"]);
  });

  it("starts over with repeat all and drops queued tracks that played", () => {
    let queue = startQueue(ids("a", "b"), 1, { shuffle: false });
    queue = enqueueTracks(queue, ids("x"), true);
    queue = nextEntry(queue, { repeat: "all", shuffle: false }).queue;
    expect(now(queue)).toBe("x");
    const wrapped = nextEntry(queue, { repeat: "all", shuffle: false });
    expect(wrapped.ended).toBe(false);
    expect(tracks(wrapped.queue)).toEqual(["a", "b"]);
  });

  it("reshuffles on wrap without repeating the last track first", () => {
    const queue = startQueue(ids("a", "b", "c"), 0, { shuffle: true, random: () => 0 });
    const last = { ...queue, current: queue.entries.length - 1 };
    const wrapped = nextEntry(last, { repeat: "all", shuffle: true, random: () => 0 }).queue;
    expect(now(wrapped)).not.toBe(now(last));
  });
});

describe("duplicates", () => {
  it("moves through the same track queued twice", () => {
    const queue = startQueue(ids("a", "b", "a", "c"), 2, { shuffle: false });
    expect(now(nextEntry(queue, { repeat: "off", shuffle: false }).queue)).toBe("c");
    expect(now(previousEntry(queue) as PlayQueue)).toBe("b");
  });

  it("removes only the named entry", () => {
    const queue = startQueue(ids("a", "b", "a"), 0, { shuffle: false });
    const { queue: next } = removeEntries(queue, [2]);
    expect(tracks(next)).toEqual(["a", "b"]);
    expect(next.current).toBe(0);
  });
});

describe("queueing", () => {
  it("plays next right after the current track and adds after earlier queued tracks", () => {
    let queue = startQueue(ids("a", "b", "c"), 0, { shuffle: false });
    queue = enqueueTracks(queue, ids("x"), false);
    queue = enqueueTracks(queue, ids("y"), false);
    queue = enqueueTracks(queue, ids("z"), true);
    expect(tracks(queue)).toEqual(["a", "z", "x", "y", "b", "c"]);
    expect(queue.entries.filter(({ user }) => user).map(({ trackId }) => trackId)).toEqual([
      "z",
      "x",
      "y",
    ]);
  });

  it("queues a track that is already queued again", () => {
    const queue = enqueueTracks(startQueue(ids("a", "b"), 0, { shuffle: false }), ids("b"), true);
    expect(tracks(queue)).toEqual(["a", "b", "b"]);
  });

  it("makes the first queued track current in an empty queue", () => {
    const queue = enqueueTracks(startQueue([], 0, { shuffle: false }), ids("a"), false);
    expect(now(queue)).toBe("a");
  });
});

describe("removing and moving", () => {
  it("continues with the successor when the current entry goes", () => {
    const queue = startQueue(ids("a", "b", "c"), 1, { shuffle: false });
    const result = removeEntries(queue, [1]);
    expect(result.currentRemoved).toBe(true);
    expect(now(result.queue)).toBe("c");
  });

  it("keeps the current entry when an earlier one goes", () => {
    const queue = startQueue(ids("a", "b", "c"), 2, { shuffle: false });
    expect(now(removeEntries(queue, [0]).queue)).toBe("c");
  });

  it("removes every entry of tracks that left the library", () => {
    const queue = startQueue(ids("a", "b", "a"), 1, { shuffle: false });
    const result = removeTracks(queue, new Set(["a"]));
    expect(tracks(result.queue)).toEqual(["b"]);
    expect(now(result.queue)).toBe("b");
  });

  it("follows the current entry when it moves", () => {
    const queue = startQueue(ids("a", "b", "c"), 0, { shuffle: false });
    const moved = moveEntry(queue, 0, 2);
    expect(tracks(moved)).toEqual(["b", "c", "a"]);
    expect(now(moved)).toBe("a");
  });

  it("clears what comes after the current track", () => {
    const queue = startQueue(ids("a", "b", "c"), 1, { shuffle: false });
    expect(tracks(clearUpcoming(queue))).toEqual(["a", "b"]);
  });

  it("skips to an entry without reordering", () => {
    const queue = startQueue(ids("a", "b", "c"), 0, { shuffle: false });
    expect(now(skipToEntry(queue, 2) as PlayQueue)).toBe("c");
    expect(skipToEntry(queue, 99)).toBeNull();
  });
});

describe("shuffle", () => {
  it("shuffles only upcoming context entries and keeps queued ones first", () => {
    let queue = startQueue(ids("a", "b", "c", "d"), 1, { shuffle: false });
    queue = enqueueTracks(queue, ids("x"), true);
    const shuffled = setQueueShuffle(queue, true, reverse);
    expect(tracks(shuffled).slice(0, 3)).toEqual(["a", "b", "x"]);
    expect(new Set(tracks(shuffled).slice(3))).toEqual(new Set(["c", "d"]));
  });

  it("restores natural order from the current track on", () => {
    const queue = startQueue(ids("a", "b", "c", "d", "e"), 2, { shuffle: true, random: reverse });
    const restored = setQueueShuffle(queue, false);
    expect(now(restored)).toBe("c");
    expect(tracks(restored).slice(restored.current + 1)).toEqual(["d", "e", "a", "b"]);
  });
});

describe("wire form", () => {
  it("round-trips", () => {
    let queue = startQueue(ids("a", "b", "a"), 1, {
      shuffle: false,
      context: { kind: "album", id: "al" },
    });
    queue = enqueueTracks(queue, ids("x"), true);
    const wire = queueToWire(queue);
    expect(wire.trackIds).toEqual(["a", "b", "x", "a"]);
    expect(wireCurrentTrackId(wire)).toBe("b");
    expect(queueFromWire(wire)).toEqual(queue);
  });
});
