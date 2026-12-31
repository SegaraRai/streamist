import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { CLIENT_ID_MAX_LENGTH } from "../primitives.ts";
import type { TrackId } from "../primitives.ts";

/*
 * Play queue state and operations. Entries are stored in playback order with played entries
 * preceding `current`. Each entry has a unique numeric ID so duplicate tracks can be targeted
 * individually. User-queued entries ("play next", "add to queue") play before remaining context
 * entries and are never shuffled; `natural` retains the unshuffled context order. See docs/PLAYBACK.md.
 */

export const PlaybackContextKindSchema = z.enum([
  "album",
  "artist",
  "playlist",
  "tag",
  "library",
  "search",
  "tracks",
]);

export const PlaybackContextSchema = z.object({
  kind: PlaybackContextKindSchema,
  id: z
    .string()
    .max(CLIENT_ID_MAX_LENGTH)
    .nullable()
    .describe("The album, artist, playlist or tag ID; null for library, search and tracks."),
});

export type PlaybackContext = z.infer<typeof PlaybackContextSchema>;

/** Context kinds resolved from each device's synced library instead of sending explicit track ID lists. */
export const REFERENCED_CONTEXT_KINDS = ["library", "artist"] as const satisfies readonly z.infer<
  typeof PlaybackContextKindSchema
>[];

export interface QueueEntry {
  readonly id: number;
  readonly trackId: TrackId;
  /** Queued by the user rather than part of the context. */
  readonly user: boolean;
}

export interface PlayQueue {
  readonly entries: readonly QueueEntry[];
  /** The index of the current entry; -1 when the queue is empty. */
  readonly current: number;
  /** The context's entry ids in natural order. */
  readonly natural: readonly number[];
  readonly nextId: number;
  readonly context: PlaybackContext | null;
}

/** Returns a number in [0, 1). */
type Random = () => number;

/** Deterministic PRNG (mulberry32) producing identical shuffle sequences across devices from a shared seed. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const EMPTY_QUEUE: PlayQueue = {
  entries: [],
  current: -1,
  natural: [],
  nextId: 0,
  context: null,
};

export function currentEntry(queue: PlayQueue): QueueEntry | null {
  return queue.entries[queue.current] ?? null;
}

function shuffledCopy<T>(values: readonly T[], random: Random): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other] as T, result[index] as T];
  }
  return result;
}

/**
 * Initializes a queue from `trackIds` at `index`. When unshuffled, preceding tracks remain as
 * played entries; when shuffled, the selected track is placed first followed by the shuffled remainder.
 */
export function startQueue(
  trackIds: readonly TrackId[],
  index: number,
  options: { shuffle: boolean; context?: PlaybackContext | null; random?: Random },
): PlayQueue {
  const all = trackIds;
  if (all.length === 0) {
    return { ...EMPTY_QUEUE, context: options.context ?? null };
  }
  const start = Math.min(Math.max(0, index), all.length - 1);
  const entries = all.map((trackId, id): QueueEntry => ({
    id,
    trackId,
    user: false,
  }));
  const natural = entries.map(({ id }) => id);
  const base = {
    natural,
    nextId: entries.length,
    context: options.context ?? null,
  };
  if (!options.shuffle) {
    return {
      ...base,
      entries,
      current: start,
    };
  }
  const first = entries[start] as QueueEntry;
  const rest = entries.filter((_, position) => position !== start);
  return {
    ...base,
    entries: [first, ...shuffledCopy(rest, options.random ?? Math.random)],
    current: 0,
  };
}

/** Sets `current` to the entry with `entryId` without reordering, or returns null if not found. */
export function skipToEntry(queue: PlayQueue, entryId: number): PlayQueue | null {
  const index = queue.entries.findIndex(({ id }) => id === entryId);
  return index < 0 ? null : { ...queue, current: index };
}

/**
 * Wraps the queue to the beginning of the context: drops played user-queued entries and,
 * when shuffled, reshuffles without starting on the track that just finished.
 */
function rewound(queue: PlayQueue, shuffle: boolean, random: Random): PlayQueue {
  const upcomingUser = queue.entries.slice(queue.current + 1).filter(({ user }) => user);
  const byId = new Map(queue.entries.map((entry) => [entry.id, entry]));
  let context = queue.natural.flatMap((id) => byId.get(id) ?? []);
  if (shuffle && context.length > 1) {
    const last = currentEntry(queue);
    context = shuffledCopy(context, random);
    if (context[0]?.trackId === last?.trackId) {
      const swap = 1 + Math.floor(random() * (context.length - 1));
      [context[0], context[swap]] = [context[swap] as QueueEntry, context[0] as QueueEntry];
    }
  }
  const entries = [...upcomingUser, ...context];
  return {
    ...queue,
    entries,
    current: entries.length > 0 ? 0 : -1,
  };
}

/**
 * Advances to the next entry, wrapping to the start past the end.
 * Sets `ended: true` when wrapping with `repeat: "off"` so playback stops at index 0.
 */
export function nextEntry(
  queue: PlayQueue,
  options: { repeat: "off" | "all" | "one"; shuffle: boolean; random?: Random },
): { queue: PlayQueue; ended: boolean } {
  if (queue.entries.length === 0) {
    return {
      queue,
      ended: true,
    };
  }
  if (queue.current + 1 < queue.entries.length) {
    return {
      queue: {
        ...queue,
        current: queue.current + 1,
      },
      ended: false,
    };
  }
  return {
    queue: rewound(queue, options.shuffle, options.random ?? Math.random),
    ended: options.repeat === "off",
  };
}

/** The entry before the current one, or null at the start of the queue. */
export function previousEntry(queue: PlayQueue): PlayQueue | null {
  return queue.current > 0 ? { ...queue, current: queue.current - 1 } : null;
}

/**
 * Goes back from the start of the queue to its last entry, or returns null when nothing else could
 * play. User-queued entries still to come move after that entry, so that they still play.
 */
export function wrapBack(queue: PlayQueue): PlayQueue | null {
  const { entries, current } = queue;
  if (current < 0) {
    return null;
  }
  const waiting = entries.slice(current + 1).filter(({ user }) => user);
  const rest = entries.filter(({ user }, index) => index <= current || !user);
  const last = rest.length - 1;
  return last === current ? null : { ...queue, entries: [...rest, ...waiting], current: last };
}

function insertEntries(
  queue: PlayQueue,
  trackIds: readonly TrackId[],
  at: number,
  user: boolean,
): PlayQueue {
  const room = LIMITS.playlistTracks - queue.entries.filter((entry) => entry.user).length;
  const added = trackIds.slice(0, Math.max(0, room)).map((trackId, offset): QueueEntry => ({
    id: queue.nextId + offset,
    trackId,
    user,
  }));
  if (added.length === 0) {
    return queue;
  }
  const entries = [...queue.entries.slice(0, at), ...added, ...queue.entries.slice(at)];
  return {
    ...queue,
    entries,
    current:
      queue.current < 0 ? 0 : queue.current >= at ? queue.current + added.length : queue.current,
    natural: user ? queue.natural : [...queue.natural, ...added.map(({ id }) => id)],
    nextId: queue.nextId + added.length,
  };
}

/**
 * Queues tracks: "play next" puts them right after the current entry, "add to queue" after the
 * entries the user queued before. A track already queued is queued again.
 */
export function enqueueTracks(
  queue: PlayQueue,
  trackIds: readonly TrackId[],
  next: boolean,
): PlayQueue {
  let at = queue.current + 1;
  if (!next) {
    while (queue.entries[at]?.user) {
      at++;
    }
  }
  return insertEntries(queue, trackIds, at, true);
}

/** Removes entries by ID; if the current entry is removed, advances to its successor. */
export function removeEntries(
  queue: PlayQueue,
  entryIds: Iterable<number>,
): { queue: PlayQueue; currentRemoved: boolean } {
  const gone = new Set(entryIds);
  const current = currentEntry(queue);
  const entries = queue.entries.filter(({ id }) => !gone.has(id));
  if (entries.length === queue.entries.length) {
    return {
      queue,
      currentRemoved: false,
    };
  }
  const removedBefore = queue.entries
    .slice(0, Math.max(0, queue.current))
    .filter(({ id }) => gone.has(id)).length;
  const currentRemoved = current !== null && gone.has(current.id);
  let index = queue.current - removedBefore;
  if (entries.length === 0) {
    index = -1;
  } else if (index >= entries.length) {
    index = currentRemoved ? 0 : entries.length - 1;
  }
  return {
    queue: {
      ...queue,
      entries,
      current: index,
      natural: queue.natural.filter((id) => !gone.has(id)),
    },
    currentRemoved,
  };
}

/** Removes all queue entries whose `trackId` is in `trackIds`. */
export function removeTracks(
  queue: PlayQueue,
  trackIds: ReadonlySet<string>,
): { queue: PlayQueue; currentRemoved: boolean } {
  return removeEntries(
    queue,
    queue.entries.filter(({ trackId }) => trackIds.has(trackId)).map(({ id }) => id),
  );
}

/** Moves `entryId` to target index `to` (indexed after removing the entry) while tracking `current`. */
export function moveEntry(queue: PlayQueue, entryId: number, to: number): PlayQueue {
  const from = queue.entries.findIndex(({ id }) => id === entryId);
  if (from < 0) {
    return queue;
  }
  const current = currentEntry(queue);
  const entries = [...queue.entries];
  const [entry] = entries.splice(from, 1);
  entries.splice(Math.min(Math.max(0, to), entries.length), 0, entry as QueueEntry);
  return {
    ...queue,
    entries,
    current: current ? entries.findIndex(({ id }) => id === current.id) : queue.current,
  };
}

/** Removes everything after the current entry. */
export function clearUpcoming(queue: PlayQueue): PlayQueue {
  return removeEntries(
    queue,
    queue.entries.slice(queue.current + 1).map(({ id }) => id),
  ).queue;
}

/**
 * Shuffles upcoming context entries or restores their natural order relative to the current track.
 * Already-played entries and user-queued entries keep their positions.
 */
export function setQueueShuffle(
  queue: PlayQueue,
  shuffle: boolean,
  random: Random = Math.random,
): PlayQueue {
  if (queue.current < 0) {
    return queue;
  }
  const done = queue.entries.slice(0, queue.current + 1);
  const upcoming = queue.entries.slice(queue.current + 1);
  const user = upcoming.filter((entry) => entry.user);
  const context = upcoming.filter((entry) => !entry.user);
  let ordered: QueueEntry[];
  if (shuffle) {
    ordered = shuffledCopy(context, random);
    // A valid random permutation can be the original order, especially with two tracks.
    if (ordered.length > 1 && ordered.every((entry, index) => entry.id === context[index]?.id)) {
      ordered.push(ordered.shift()!);
    }
  } else {
    const rank = new Map(queue.natural.map((id, position) => [id, position]));
    // Where the current track stands in the natural order; a queued track counts as the last
    // context track before it.
    const anchor = done.toReversed().find((entry) => !entry.user);
    const pivot = anchor ? (rank.get(anchor.id) ?? -1) : -1;
    const position = (entry: QueueEntry) => {
      const value = rank.get(entry.id) ?? Number.MAX_SAFE_INTEGER;
      return value > pivot ? value - pivot : value + queue.natural.length;
    };
    ordered = context.toSorted((a, b) => position(a) - position(b));
  }
  return {
    ...queue,
    entries: [...done, ...user, ...ordered],
  };
}
