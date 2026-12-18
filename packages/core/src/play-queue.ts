import { z } from "zod";

import { LIMITS } from "./limits.ts";
import { TrackIdSchema, type TrackId } from "./primitives.ts";

/*
 * The play queue: the entries in the order they play, with the ones already played before the
 * current one. Each entry has an id of its own, so the same track may be queued twice and every
 * edit names the entry it means. Entries the user queued ("play next", "add to queue") play
 * before the rest of the context and are never shuffled; the context's natural order is kept so
 * that shuffle can be undone. See docs/PLAYBACK.md.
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
  id: z.string().max(64).nullable(),
});

const EntryIdSchema = z.int().nonnegative();

/** A queue as devices share it: parallel arrays, compact for queues of thousands of tracks. */
export const PlaybackQueueSchema = z
  .object({
    /** The tracks in playing order. */
    trackIds: z.array(TrackIdSchema).max(LIMITS.playlistTracks),
    /** `entryIds[i]` is the entry of `trackIds[i]`. */
    entryIds: z.array(EntryIdSchema).max(LIMITS.playlistTracks),
    /** The entries the user queued. */
    user: z.array(EntryIdSchema).max(LIMITS.playlistTracks),
    /** The context's entries in their natural order. */
    natural: z.array(EntryIdSchema).max(LIMITS.playlistTracks),
    /** The index of the current entry, or -1. */
    current: z.int().min(-1),
    /** The id the next new entry takes. */
    nextId: EntryIdSchema,
    context: PlaybackContextSchema.nullable(),
  })
  .refine(
    (queue) =>
      queue.entryIds.length === queue.trackIds.length &&
      queue.current < queue.trackIds.length &&
      queue.current >= 0 === queue.trackIds.length > 0,
    "The entries must match the tracks.",
  );

export type PlaybackContextKind = z.infer<typeof PlaybackContextKindSchema>;
export type PlaybackContext = z.infer<typeof PlaybackContextSchema>;
export type PlaybackQueueWire = z.infer<typeof PlaybackQueueSchema>;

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
export type Random = () => number;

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
 * Starts a context at one of its tracks. In order, the tracks before it stay in the queue as
 * played; shuffled, it plays first and the rest follow in a random order.
 */
export function startQueue(
  trackIds: readonly TrackId[],
  index: number,
  options: { shuffle: boolean; context?: PlaybackContext | null; random?: Random },
): PlayQueue {
  const all = trackIds.slice(0, LIMITS.playlistTracks);
  if (all.length === 0) {
    return { ...EMPTY_QUEUE, context: options.context ?? null };
  }
  const start = Math.min(Math.max(0, index), all.length - 1);
  const entries = all.map((trackId, id): QueueEntry => ({ id, trackId, user: false }));
  const natural = entries.map(({ id }) => id);
  const base = { natural, nextId: entries.length, context: options.context ?? null };
  if (!options.shuffle) {
    return { ...base, entries, current: start };
  }
  const first = entries[start] as QueueEntry;
  const rest = entries.filter((_, position) => position !== start);
  return {
    ...base,
    entries: [first, ...shuffledCopy(rest, options.random ?? Math.random)],
    current: 0,
  };
}

export function queueFromWire(wire: PlaybackQueueWire): PlayQueue {
  const user = new Set(wire.user);
  const entries = wire.entryIds.map((id, position): QueueEntry => ({
    id,
    trackId: wire.trackIds[position] as TrackId,
    user: user.has(id),
  }));
  const present = new Set(wire.entryIds);
  return {
    entries,
    current: wire.current,
    natural: wire.natural.filter((id) => present.has(id) && !user.has(id)),
    nextId: wire.entryIds.reduce((next, id) => Math.max(next, id + 1), wire.nextId),
    context: wire.context,
  };
}

export function queueToWire(queue: PlayQueue): PlaybackQueueWire {
  return {
    trackIds: queue.entries.map(({ trackId }) => trackId),
    entryIds: queue.entries.map(({ id }) => id),
    user: queue.entries.filter(({ user }) => user).map(({ id }) => id),
    natural: [...queue.natural],
    current: queue.current,
    nextId: queue.nextId,
    context: queue.context,
  };
}

/** The track a shared queue is at. */
export function wireCurrentTrackId(wire: PlaybackQueueWire): TrackId | null {
  return wire.trackIds[wire.current] ?? null;
}

/** Moves to an entry, leaving the order as it is. */
export function skipToEntry(queue: PlayQueue, entryId: number): PlayQueue | null {
  const index = queue.entries.findIndex(({ id }) => id === entryId);
  return index < 0 ? null : { ...queue, current: index };
}

/**
 * Starts the context again from its beginning: queued entries that played are gone, and a
 * shuffled context gets a new order that does not start with the track that just played.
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
  return { ...queue, entries, current: entries.length > 0 ? 0 : -1 };
}

/**
 * The entry after the current one. Past the end it starts over; `ended` says that playback
 * should stop there, at the start, because repeat is off.
 */
export function nextEntry(
  queue: PlayQueue,
  options: { repeat: "off" | "all" | "one"; shuffle: boolean; random?: Random },
): { queue: PlayQueue; ended: boolean } {
  if (queue.entries.length === 0) {
    return { queue, ended: true };
  }
  if (queue.current + 1 < queue.entries.length) {
    return { queue: { ...queue, current: queue.current + 1 }, ended: false };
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

function insertEntries(
  queue: PlayQueue,
  trackIds: readonly TrackId[],
  at: number,
  user: boolean,
): PlayQueue {
  const room = LIMITS.playlistTracks - queue.entries.length;
  const added = trackIds
    .slice(0, Math.max(0, room))
    .map((trackId, offset): QueueEntry => ({ id: queue.nextId + offset, trackId, user }));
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

/** Removes entries. When the current one goes, its successor becomes current. */
export function removeEntries(
  queue: PlayQueue,
  entryIds: Iterable<number>,
): { queue: PlayQueue; currentRemoved: boolean } {
  const gone = new Set(entryIds);
  const current = currentEntry(queue);
  const entries = queue.entries.filter(({ id }) => !gone.has(id));
  if (entries.length === queue.entries.length) {
    return { queue, currentRemoved: false };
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

/** Removes every entry of these tracks, as when they leave the library. */
export function removeTracks(
  queue: PlayQueue,
  trackIds: ReadonlySet<string>,
): { queue: PlayQueue; currentRemoved: boolean } {
  return removeEntries(
    queue,
    queue.entries.filter(({ trackId }) => trackIds.has(trackId)).map(({ id }) => id),
  );
}

/** Moves an entry to an index of the queue as it stands without it. */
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
 * Shuffles the context entries still to come, or puts them back in natural order from the
 * current track on. Played entries and the ones the user queued keep their place.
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
  return { ...queue, entries: [...done, ...user, ...ordered] };
}
