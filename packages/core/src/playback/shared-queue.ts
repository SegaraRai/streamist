import { z } from "zod";

import {
  compareLibraryTracks,
  isArtistPlayableTrack,
  type ContextTrack,
} from "../library/track-order.ts";
import { LIMITS } from "../limits.ts";
import {
  TimestampSchema,
  TrackIdSchema,
  type TrackId,
  CLIENT_ID_MAX_LENGTH,
} from "../primitives.ts";
import {
  EMPTY_QUEUE,
  PlaybackContextSchema,
  REFERENCED_CONTEXT_KINDS,
  clearUpcoming,
  currentEntry,
  enqueueTracks,
  moveEntry,
  nextEntry,
  previousEntry,
  removeEntries,
  seededRandom,
  setQueueShuffle,
  skipToEntry,
  startQueue,
  wrapBack,
  type PlayQueue,
  type PlaybackContext,
} from "./play-queue.ts";

/*
 * Replicated queue wire representation. Instead of transmitting full entry lists, devices share
 * a context reference (or explicit track list), starting index, shuffle seed, and edit log (`ops`).
 * Each device replays these deterministically against its synced library to produce identical entry IDs.
 */

/** Maximum entries returned per queue page request. */
export const MAX_QUEUE_PAGE = 500;

/** Maximum operations retained in `wire.ops`; further edits are rejected until a new context starts. */
export const MAX_QUEUE_OPS = 1_000;

const SeedSchema = z.int().nonnegative().max(0xffff_ffff);

const EntryIdSchema = z.int().nonnegative();

const QueueOpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("enqueue"),
    trackIds: z.array(TrackIdSchema).min(1).max(LIMITS.playlistTracks),
    next: z.boolean(),
    /** Current entry ID at the time of the operation, used as the anchor for "play next". */
    at: EntryIdSchema.nullable(),
  }),
  z.object({
    type: z.literal("remove"),
    entryIds: z.array(EntryIdSchema).min(1).max(LIMITS.playlistTracks),
  }),
  z.object({
    type: z.literal("move"),
    entryId: EntryIdSchema,
    to: z.int().nonnegative(),
  }),
  z.object({
    type: z.literal("clear"),
    at: EntryIdSchema.nullable(),
  }),
  z.object({
    type: z.literal("shuffle"),
    on: z.boolean(),
    seed: SeedSchema,
    at: EntryIdSchema.nullable(),
  }),
  /** Queue wrapped past the last entry and restarted from the beginning. */
  z.object({
    type: z.literal("rewind"),
    shuffle: z.boolean(),
    seed: SeedSchema,
    at: EntryIdSchema.nullable(),
  }),
  /** Went back from the first entry to the last one while user entries were still to come. */
  z.object({
    type: z.literal("wrapBack"),
    at: EntryIdSchema.nullable(),
  }),
]);

type QueueOp = z.infer<typeof QueueOpSchema>;

export const PlaybackQueueSchema = z
  .object({
    /** Changes whenever a new context starts, so devices can replay only the new edits. */
    id: z.string().min(1).max(CLIENT_ID_MAX_LENGTH),
    context: PlaybackContextSchema.nullable(),
    /** A listed context's tracks; null for a referenced one. */
    trackIds: z.array(TrackIdSchema).max(LIMITS.playlistTracks).nullable(),
    /** A referenced context leaves out the tracks added after it started. */
    startedAt: TimestampSchema,
    /** The index of the first track in the context's natural order. */
    start: z.int().nonnegative(),
    /** The seed of the starting shuffle, or null when it started in order. */
    seed: SeedSchema.nullable(),
    ops: z.array(QueueOpSchema).max(MAX_QUEUE_OPS),
    /** The current entry, or null for an empty queue. */
    current: EntryIdSchema.nullable(),
    /** Track ID of the current entry, used as fallback if library changes shift entry indices. */
    currentTrackId: TrackIdSchema.nullable(),
  })
  .refine(
    (queue) =>
      queue.ops.reduce(
        (total, op) => total + (op.type === "enqueue" ? op.trackIds.length : 0),
        0,
      ) <= LIMITS.playlistTracks,
    "A queue holds at most so many queued tracks.",
  );

export type PlaybackQueueWire = z.infer<typeof PlaybackQueueSchema>;

export const PlaybackQueuePageRequestSchema = z.object({
  /** Zero-based starting offset; defaults to the current entry index when omitted. */
  offset: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_QUEUE_PAGE).default(50),
});

/** Serialized queue entry returned by paginated queue endpoints. */
export const PlaybackQueueEntrySchema = z.object({
  /** Zero-based position in the full queue. */
  index: z.int().nonnegative(),
  /** Stable entry identifier targeted by commands such as `removeEntries` and `moveEntry`. */
  entryId: EntryIdSchema,
  trackId: TrackIdSchema,
  /** Queued with play next or add to queue, rather than part of the context. */
  user: z.boolean(),
});

export type PlaybackQueueEntry = z.infer<typeof PlaybackQueueEntrySchema>;

/** Paginated slice of the play queue in playback order, used by the CLI and agent tools. */
export const PlaybackQueuePageSchema = z.object({
  context: PlaybackContextSchema.nullable(),
  /** How many entries the queue has. */
  total: z.int().nonnegative(),
  /** The index of the current entry, or -1. */
  currentIndex: z.int().min(-1),
  offset: z.int().nonnegative(),
  entries: z.array(PlaybackQueueEntrySchema),
});

export type PlaybackQueuePage = z.infer<typeof PlaybackQueuePageSchema>;

export function isReferencedContext(context: PlaybackContext | null): boolean {
  return context !== null && (REFERENCED_CONTEXT_KINDS as readonly string[]).includes(context.kind);
}

/** Resolves tracks belonging to a referenced context at `startedAt`, in canonical library order. */
export function referencedContextTrackIds(
  tracks: readonly ContextTrack[],
  context: PlaybackContext,
  startedAt: string,
): TrackId[] {
  const cutoff = Date.parse(startedAt);
  return tracks
    .filter(
      (track) =>
        // A track without a readable date counts as old.
        !(Date.parse(track.createdAt ?? "") > cutoff) &&
        (context.kind === "library" ||
          (context.kind === "artist" &&
            context.id !== null &&
            isArtistPlayableTrack(track, context.id))),
    )
    .toSorted(compareLibraryTracks)
    .map(({ id }) => id as TrackId);
}

/**
 * Computes the `startedAt` cutoff for a new referenced context: `max(now, max(track.createdAt))`
 * so clock skew behind the server never excludes tracks already present on the device.
 */
export function contextStartTime(
  tracks: readonly Pick<ContextTrack, "createdAt">[],
  now: Date = new Date(),
): string {
  let latest = now.getTime();
  for (const track of tracks) {
    const created = track.createdAt ? Date.parse(track.createdAt) : Number.NaN;
    if (created > latest) {
      latest = created;
    }
  }
  return new Date(latest).toISOString();
}

/** Callback resolving a referenced context into ordered track IDs from the local library. */
export type ContextResolver = (context: PlaybackContext, startedAt: string) => readonly TrackId[];

/** Materialized `PlayQueue` paired with its serializable `PlaybackQueueWire`. */
export interface SharedQueue {
  readonly wire: PlaybackQueueWire;
  readonly queue: PlayQueue;
}

export const EMPTY_SHARED_QUEUE: SharedQueue = {
  wire: {
    id: "empty",
    context: null,
    trackIds: [],
    startedAt: new Date(0).toISOString(),
    start: 0,
    seed: null,
    ops: [],
    current: null,
    currentTrackId: null,
  },
  queue: EMPTY_QUEUE,
};

function newId(random: () => number): string {
  return Math.floor(random() * 0xffff_ffff).toString(36) + Date.now().toString(36);
}

function newSeed(random: () => number): number {
  return Math.floor(random() * 0xffff_ffff);
}

function atCurrent(queue: PlayQueue, entryId: number | null): PlayQueue {
  if (entryId === null) {
    return queue;
  }
  const index = queue.entries.findIndex(({ id }) => id === entryId);
  return index < 0 ? queue : { ...queue, current: index };
}

function applyOp(queue: PlayQueue, op: QueueOp): PlayQueue {
  switch (op.type) {
    case "enqueue":
      return enqueueTracks(atCurrent(queue, op.at), op.trackIds, op.next);
    case "remove":
      return removeEntries(queue, op.entryIds).queue;
    case "move":
      return moveEntry(queue, op.entryId, op.to);
    case "clear":
      return clearUpcoming(atCurrent(queue, op.at));
    case "shuffle":
      return setQueueShuffle(atCurrent(queue, op.at), op.on, seededRandom(op.seed));
    case "wrapBack": {
      const from = atCurrent(queue, op.at);
      return wrapBack(from) ?? from;
    }
    default: {
      // "rewind"
      const from = atCurrent(queue, op.at);
      return nextEntry(
        {
          ...from,
          current: from.entries.length - 1,
        },
        {
          repeat: "all",
          shuffle: op.shuffle,
          random: seededRandom(op.seed),
        },
      ).queue;
    }
  }
}

function withCurrent(wire: PlaybackQueueWire, queue: PlayQueue): SharedQueue {
  const entry = currentEntry(queue);
  return {
    wire: {
      ...wire,
      current: entry?.id ?? null,
      currentTrackId: entry?.trackId ?? null,
    },
    queue,
  };
}

/** Aligns `queue.current` with `wire.current`, falling back to `wire.currentTrackId` if entry IDs shifted. */
function placeCurrent(queue: PlayQueue, wire: PlaybackQueueWire): PlayQueue {
  if (wire.current === null) {
    return queue.entries.length > 0 ? { ...queue, current: 0 } : queue;
  }
  const index = queue.entries.findIndex(({ id }) => id === wire.current);
  if (index >= 0 && queue.entries[index]?.trackId === wire.currentTrackId) {
    return {
      ...queue,
      current: index,
    };
  }
  const byTrack = queue.entries.findIndex(({ trackId }) => trackId === wire.currentTrackId);
  if (byTrack >= 0) {
    return {
      ...queue,
      current: byTrack,
    };
  }
  return {
    ...queue,
    current: queue.entries.length > 0 ? Math.max(0, index) : -1,
  };
}

/** The tracks a queue's context starts from. */
function contextTracks(wire: PlaybackQueueWire, resolve: ContextResolver): readonly TrackId[] {
  if (wire.trackIds) {
    return wire.trackIds;
  }
  return wire.context ? resolve(wire.context, wire.startedAt) : [];
}

/**
 * Whether `wire` only adds operations to those that `previous` has replayed. Operations are only
 * ever appended, except that going back to the previous pass takes back the `rewind` at the end.
 */
export function continuesQueue(wire: PlaybackQueueWire, previous: SharedQueue): boolean {
  const { id, ops } = previous.wire;
  if (
    id !== wire.id ||
    ops.length > wire.ops.length ||
    // An empty queue may mean its context could not be resolved.
    previous.queue.entries.length === 0
  ) {
    return false;
  }
  for (let index = ops.length - 1; index >= 0; index--) {
    const op = ops[index]!;
    if (op.type !== "rewind") {
      break;
    }
    const other = wire.ops[index]!;
    if (
      other.type !== "rewind" ||
      other.seed !== op.seed ||
      other.shuffle !== op.shuffle ||
      other.at !== op.at
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Materializes a `SharedQueue` from `wire`. When `wire` continues `previous`, only the newly
 * appended operations are replayed.
 */
export function sharedQueueFromWire(
  wire: PlaybackQueueWire,
  resolve: ContextResolver,
  previous?: SharedQueue,
): SharedQueue {
  let queue: PlayQueue;
  let from = 0;
  if (previous && continuesQueue(wire, previous)) {
    queue = previous.queue;
    from = previous.wire.ops.length;
  } else {
    const tracks = contextTracks(wire, resolve);
    queue = startQueue(tracks, Math.min(wire.start, Math.max(0, tracks.length - 1)), {
      shuffle: wire.seed !== null,
      context: wire.context,
      random: seededRandom(wire.seed ?? 0),
    });
  }
  for (const op of wire.ops.slice(from)) {
    queue = applyOp(queue, op);
  }
  return {
    wire,
    queue: placeCurrent(queue, wire),
  };
}

/** Starts a new `SharedQueue` at `start`. Referenced contexts are resolved via `resolve` and omit `trackIds` on the wire. */
export function startSharedQueue(
  source: {
    context: PlaybackContext | null;
    trackIds?: readonly TrackId[] | null;
  },
  start: {
    index: number;
    trackId?: TrackId | null;
  },
  options: {
    shuffle: boolean;
    resolve: ContextResolver;
    /** When a referenced context starts; see `contextStartTime`. */
    startedAt?: string;
    now?: Date;
    random?: () => number;
  },
): SharedQueue {
  const random = options.random ?? Math.random;
  const startedAt = options.startedAt ?? (options.now ?? new Date()).toISOString();
  const referenced = isReferencedContext(source.context) && source.context !== null;
  const listed = referenced
    ? null
    : (source.trackIds ?? []).slice(0, LIMITS.playlistTracks).map((id) => id);
  const tracks = referenced
    ? options.resolve(source.context as PlaybackContext, startedAt)
    : (listed ?? []);
  let index = Math.min(Math.max(0, start.index), Math.max(0, tracks.length - 1));
  if (start.trackId && tracks[index] !== start.trackId) {
    index = Math.max(0, tracks.indexOf(start.trackId));
  }
  const wire: PlaybackQueueWire = {
    id: newId(random),
    context: source.context,
    trackIds: listed,
    startedAt,
    start: index,
    seed: options.shuffle ? newSeed(random) : null,
    ops: [],
    current: null,
    currentTrackId: null,
  };
  const queue = startQueue(tracks, index, {
    shuffle: options.shuffle,
    context: source.context,
    random: seededRandom(wire.seed ?? 0),
  });
  return withCurrent(wire, queue);
}

/** User-initiated queue mutation before attaching current entry ID and PRNG seed. */
export type QueueEdit =
  | { type: "enqueue"; trackIds: readonly TrackId[]; next: boolean }
  | { type: "remove"; entryIds: readonly number[] }
  | { type: "move"; entryId: number; to: number }
  | { type: "clear" }
  | { type: "shuffle"; on: boolean };

/** Appends and applies a `QueueEdit`, returning null if `MAX_QUEUE_OPS` or the track limit is reached. */
export function editSharedQueue(
  shared: SharedQueue,
  edit: QueueEdit,
  random: () => number = Math.random,
): SharedQueue | null {
  if (shared.wire.ops.length >= MAX_QUEUE_OPS) {
    return null;
  }
  const at = currentEntry(shared.queue)?.id ?? null;
  let op: QueueOp;
  switch (edit.type) {
    case "enqueue": {
      const queued = shared.wire.ops.reduce(
        (total, candidate) =>
          total + (candidate.type === "enqueue" ? candidate.trackIds.length : 0),
        0,
      );
      const room = LIMITS.playlistTracks - queued;
      if (room <= 0 || edit.trackIds.length === 0) {
        return null;
      }
      op = {
        type: "enqueue",
        trackIds: edit.trackIds.slice(0, room),
        next: edit.next,
        at,
      };
      break;
    }
    case "remove":
      op = {
        type: "remove",
        entryIds: [...edit.entryIds],
      };
      break;
    case "move":
      op = {
        type: "move",
        entryId: edit.entryId,
        to: edit.to,
      };
      break;
    case "clear":
      op = {
        type: "clear",
        at,
      };
      break;
    case "shuffle":
      op = {
        type: "shuffle",
        on: edit.on,
        seed: newSeed(random),
        at,
      };
      break;
  }
  const wire = {
    ...shared.wire,
    ops: [...shared.wire.ops, op],
  };
  return withCurrent(wire, applyOp(shared.queue, op));
}

/** Deterministic seed for a queue's next pass, so mirror devices preview the same shuffle. */
function rewindSeed(wire: PlaybackQueueWire): number {
  let seed = wire.ops.length;
  for (const char of wire.id) {
    seed = Math.imul(seed, 31) + char.charCodeAt(0);
  }
  return seed >>> 0;
}

/** Advances to the next entry, recording a rewind operation on wrap (`ended: true` when repeat is off). */
export function nextSharedQueue(
  shared: SharedQueue,
  options: {
    repeat: "off" | "all" | "one";
    shuffle: boolean;
    resolve: ContextResolver;
    random?: () => number;
  },
): {
  shared: SharedQueue;
  ended: boolean;
} {
  const { queue } = shared;
  const random = options.random ?? seededRandom(rewindSeed(shared.wire));
  const ended = options.repeat === "off";
  if (queue.entries.length === 0) {
    return {
      shared,
      ended: true,
    };
  }
  if (queue.current + 1 < queue.entries.length) {
    return {
      shared: withCurrent(shared.wire, {
        ...queue,
        current: queue.current + 1,
      }),
      ended: false,
    };
  }
  if (shared.wire.ops.length >= MAX_QUEUE_OPS) {
    // Op log is full; reset to a fresh wire ID without prior edits.
    const wire: PlaybackQueueWire = {
      ...shared.wire,
      id: newId(random),
      start: 0,
      seed: options.shuffle ? newSeed(random) : null,
      ops: [],
      current: null,
      currentTrackId: null,
    };
    return {
      shared: withCurrent(wire, sharedQueueFromWire(wire, options.resolve).queue),
      ended,
    };
  }
  const op: QueueOp = {
    type: "rewind",
    shuffle: options.shuffle,
    seed: newSeed(random),
    at: currentEntry(queue)?.id ?? null,
  };
  return {
    shared: withCurrent(
      {
        ...shared.wire,
        ops: [...shared.wire.ops, op],
      },
      applyOp(queue, op),
    ),
    ended,
  };
}

interface NextPassOptions {
  repeat: "off" | "all" | "one";
  shuffle: boolean;
  resolve: ContextResolver;
}

/** Computes the queue state for the next pass after the final entry. */
export function nextPass(shared: SharedQueue, options: NextPassOptions): SharedQueue {
  const { queue } = shared;
  return nextSharedQueue(
    {
      ...shared,
      queue: {
        ...queue,
        current: queue.entries.length - 1,
      },
    },
    options,
  ).shared;
}

/**
 * Returns queue entry indices for upcoming playable tracks (skipping missing track IDs).
 * When repeat is enabled, appends entries from the next pass up to the current or first repeated entry.
 */
export function upcomingEntries(
  shared: SharedQueue,
  options: NextPassOptions & {
    has: (trackId: TrackId) => boolean;
    /** Maximum number of upcoming indices to return (enables early exit on large queues). */
    limit?: number;
  },
): number[] {
  const { entries, current } = shared.queue;
  const { limit } = options;
  if (limit !== undefined) {
    const nearest: number[] = [];
    for (let index = current + 1; index < entries.length && nearest.length < limit; index++) {
      const entry = entries[index];
      if (entry && options.has(entry.trackId)) {
        nearest.push(index);
      }
    }
    if (nearest.length === limit || options.repeat === "off") {
      return nearest;
    }
  }
  const currentTrack = entries[current];
  const indexes = new Map<number, number>();
  for (const [index, { id, trackId }] of entries.entries()) {
    if (options.has(trackId)) {
      indexes.set(id, index);
    }
  }
  const upcoming = [...indexes.values()].filter((index) => index > current);
  if (options.repeat === "off" || !currentTrack || !indexes.has(currentTrack.id)) {
    return upcoming.slice(0, limit);
  }
  const seen = new Set(upcoming);
  for (const { id } of nextPass(shared, options).queue.entries) {
    const index = indexes.get(id);
    if (id === currentTrack.id || (index !== undefined && seen.has(index))) {
      break;
    }
    if (index !== undefined) {
      upcoming.push(index);
    }
  }
  return upcoming.slice(0, limit);
}

/**
 * Takes back the wrap that started the current pass, returning to the entry played before it.
 * Null when the queue was edited since or its context can no longer be resolved.
 */
function previousPass(shared: SharedQueue, resolve: ContextResolver): SharedQueue | null {
  const { wire, queue } = shared;
  const op = wire.ops.at(-1);
  if (op?.type !== "rewind" || op.at === null || op.at === currentEntry(queue)?.id) {
    return null;
  }
  // The rewind dropped the entry if the user had queued it.
  const trackId = queue.entries.find(({ id }) => id === op.at)?.trackId ?? null;
  const before = sharedQueueFromWire(
    {
      ...wire,
      ops: wire.ops.slice(0, -1),
      current: op.at,
      currentTrackId: trackId,
    },
    resolve,
  );
  const entry = currentEntry(before.queue);
  return entry && (trackId ? entry.trackId === trackId : entry.id === op.at)
    ? withCurrent(before.wire, before.queue)
    : null;
}

/**
 * Goes back to the previous entry. From the first one, this returns to the pass before it, or to
 * the last entry while repeating. Null when there is nothing to go back to.
 */
export function previousSharedQueue(
  shared: SharedQueue,
  options: Pick<NextPassOptions, "repeat" | "resolve">,
): SharedQueue | null {
  const { wire, queue } = shared;
  const previous = previousEntry(queue);
  if (previous) {
    return withCurrent(wire, previous);
  }
  const before = previousPass(shared, options.resolve);
  if (before || options.repeat === "off") {
    return before;
  }
  const last = wrapBack(queue);
  if (!last || last.current === last.entries.length - 1) {
    return last && withCurrent(wire, last);
  }
  // Other devices have to move the user entries as well.
  return wire.ops.length < MAX_QUEUE_OPS
    ? withCurrent(
        {
          ...wire,
          ops: [
            ...wire.ops,
            {
              type: "wrapBack",
              at: currentEntry(queue)?.id ?? null,
            },
          ],
        },
        last,
      )
    : null;
}

export function skipSharedQueue(shared: SharedQueue, entryId: number): SharedQueue | null {
  const queue = skipToEntry(shared.queue, entryId);
  return queue ? withCurrent(shared.wire, queue) : null;
}

/** Removes `entryIds` from `shared` and reports whether the current entry was among them. */
export function removeFromSharedQueue(
  shared: SharedQueue,
  entryIds: readonly number[],
): {
  shared: SharedQueue;
  currentRemoved: boolean;
} | null {
  const before = currentEntry(shared.queue)?.id;
  const next = editSharedQueue(shared, {
    type: "remove",
    entryIds,
  });
  if (!next) {
    return null;
  }
  return {
    shared: next,
    currentRemoved: before !== undefined && entryIds.includes(before),
  };
}

/** Returns a paginated slice of `shared.queue`, starting at `current` when `offset` is omitted. */
export function queuePage(
  shared: SharedQueue,
  page: { offset?: number | undefined; limit: number },
): PlaybackQueuePage {
  const { queue } = shared;
  const offset = Math.min(page.offset ?? Math.max(0, queue.current), queue.entries.length);
  return {
    context: shared.wire.context,
    total: queue.entries.length,
    currentIndex: queue.current,
    offset,
    entries: queue.entries
      .slice(offset, offset + Math.min(page.limit, MAX_QUEUE_PAGE))
      .map((entry, position) => ({
        index: offset + position,
        entryId: entry.id,
        trackId: entry.trackId,
        user: entry.user,
      })),
  };
}
