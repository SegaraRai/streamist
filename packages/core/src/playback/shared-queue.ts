import { z } from "zod";

import { isPerformingCredit, type CreditRole } from "../library/credits.ts";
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
  type PlayQueue,
  type PlaybackContext,
} from "./play-queue.ts";

/*
 * The queue as devices share it: not its entries but how to build them. A listed context carries
 * its tracks; a referenced one (the whole library, an artist) only names itself, and every device
 * builds its tracks from the library it syncs. Then the start, the shuffle seed and the edits made
 * since replay the same queue everywhere, with the same entry ids, at any library size.
 */

/** The most entries one page of a queue lists. */
export const MAX_QUEUE_PAGE = 500;

const SeedSchema = z.int().nonnegative().max(0xffff_ffff);
const EntryIdSchema = z.int().nonnegative();

export const QueueOpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("enqueue"),
    trackIds: z.array(TrackIdSchema).min(1).max(LIMITS.playlistTracks),
    next: z.boolean(),
    /** The entry that was current, which "play next" follows. */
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
  /** The queue ended and started over from its first track. */
  z.object({
    type: z.literal("rewind"),
    shuffle: z.boolean(),
    seed: SeedSchema,
    at: EntryIdSchema.nullable(),
  }),
]);

/** The most edits one queue keeps; past it, edits wait for the next context. */
export const MAX_QUEUE_OPS = 1_000;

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
    /** The current entry's track: it wins when a library change moved the entries. */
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

export type QueueOp = z.infer<typeof QueueOpSchema>;
export type PlaybackQueueWire = z.infer<typeof PlaybackQueueSchema>;

/** The fields of a track that decide which contexts it is in and where. */
export interface ContextTrack {
  readonly id: string;
  readonly albumId?: string | undefined;
  readonly discNumber?: number | undefined;
  readonly trackNumber?: number | undefined;
  readonly createdAt?: string | undefined;
  readonly credits?:
    | readonly {
        readonly artistId: string;
        readonly role?: CreditRole | undefined;
      }[]
    | undefined;
  /** Primary artists of the track's album, so playing an artist includes their albums' tracks. */
  readonly albumPrimaryArtistIds?: readonly string[] | undefined;
}

/** Whether playing an artist includes `track`: they are a primary album artist or perform on it. */
export function isArtistPlayableTrack(track: ContextTrack, artistId: string): boolean {
  return (
    (track.albumPrimaryArtistIds ?? []).includes(artistId) ||
    (track.credits ?? []).some(
      (credit) =>
        credit.artistId === artistId &&
        (credit.role === undefined || isPerformingCredit({ role: credit.role })),
    )
  );
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The library's track order: by album, disc and track, then id. It is total and independent of
 * locale, so every device puts a referenced context in the same order.
 */
export function compareLibraryTracks(left: ContextTrack, right: ContextTrack): number {
  return (
    compareIds(left.albumId ?? "", right.albumId ?? "") ||
    (left.discNumber ?? 0) - (right.discNumber ?? 0) ||
    (left.trackNumber ?? 0) - (right.trackNumber ?? 0) ||
    compareIds(left.id, right.id)
  );
}

export function isReferencedContext(context: PlaybackContext | null): boolean {
  return context !== null && (REFERENCED_CONTEXT_KINDS as readonly string[]).includes(context.kind);
}

/** The tracks of a referenced context, in its natural order, as it was at `startedAt`. */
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
 * When a referenced context starts: now, or later if the library has a track stamped later, as a
 * clock behind the server's would make it. Every track the device has then is in the context.
 */
export function contextStartTime(tracks: readonly ContextTrack[], now: Date = new Date()): string {
  let latest = now.getTime();
  for (const track of tracks) {
    const created = track.createdAt ? Date.parse(track.createdAt) : Number.NaN;
    if (created > latest) {
      latest = created;
    }
  }
  return new Date(latest).toISOString();
}

/** Builds a referenced context's tracks, from the library the device has. */
export type ContextResolver = (context: PlaybackContext, startedAt: string) => readonly TrackId[];

/** A queue together with the instructions that build it. */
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
    default: {
      // "rewind"
      const from = atCurrent(queue, op.at);
      return nextEntry(
        { ...from, current: from.entries.length - 1 },
        { repeat: "all", shuffle: op.shuffle, random: seededRandom(op.seed) },
      ).queue;
    }
  }
}

function withCurrent(wire: PlaybackQueueWire, queue: PlayQueue): SharedQueue {
  const entry = currentEntry(queue);
  return {
    wire: { ...wire, current: entry?.id ?? null, currentTrackId: entry?.trackId ?? null },
    queue,
  };
}

/** Points the queue at the wire's current entry, or at its track if the entries moved. */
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
 * Builds the queue a wire describes. Pass what the device built last: when it is the same
 * context, only the edits made since are replayed.
 */
export function sharedQueueFromWire(
  wire: PlaybackQueueWire,
  resolve: ContextResolver,
  previous?: SharedQueue,
): SharedQueue {
  let queue: PlayQueue;
  let from = 0;
  if (
    previous &&
    previous.wire.id === wire.id &&
    previous.wire.ops.length <= wire.ops.length &&
    previous.queue !== EMPTY_QUEUE
  ) {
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

/**
 * Starts a context at one of its tracks. A referenced context is built with `resolve`; its
 * tracks are not part of the wire.
 */
export function startSharedQueue(
  source: { context: PlaybackContext | null; trackIds?: readonly TrackId[] | null },
  start: { index: number; trackId?: TrackId | null },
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

/** An edit the user makes; the current entry and any seed are filled in. */
export type QueueEdit =
  | { type: "enqueue"; trackIds: readonly TrackId[]; next: boolean }
  | { type: "remove"; entryIds: readonly number[] }
  | { type: "move"; entryId: number; to: number }
  | { type: "clear" }
  | { type: "shuffle"; on: boolean };

/** Applies an edit, or returns null when the queue has no room for it. */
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

/** Moves to the next entry; past the end the queue starts over (`ended` with repeat off). */
export function nextSharedQueue(
  shared: SharedQueue,
  options: {
    repeat: "off" | "all" | "one";
    shuffle: boolean;
    resolve: ContextResolver;
    random?: () => number;
  },
): { shared: SharedQueue; ended: boolean } {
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
      shared: withCurrent(shared.wire, { ...queue, current: queue.current + 1 }),
      ended: false,
    };
  }
  if (shared.wire.ops.length >= MAX_QUEUE_OPS) {
    // No room to record the rewind: the context starts afresh instead, without the edits.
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

/** The queue as it starts over after its last entry. */
export function nextPass(shared: SharedQueue, options: NextPassOptions): SharedQueue {
  const { queue } = shared;
  return nextSharedQueue(
    { ...shared, queue: { ...queue, current: queue.entries.length - 1 } },
    options,
  ).shared;
}

/**
 * What plays next if the user skips forward, as indexes of the queue's entries. While repeating,
 * the start of the next pass follows, up to the current track or the first one already listed,
 * omitting queued tracks that have already played. Tracks the library lacks are left out.
 */
export function upcomingEntries(
  shared: SharedQueue,
  options: NextPassOptions & {
    has: (trackId: TrackId) => boolean;
    /** How many are wanted. A few are found without going through a queue of thousands. */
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

export function previousSharedQueue(shared: SharedQueue): SharedQueue | null {
  const queue = previousEntry(shared.queue);
  return queue ? withCurrent(shared.wire, queue) : null;
}

export function skipSharedQueue(shared: SharedQueue, entryId: number): SharedQueue | null {
  const queue = skipToEntry(shared.queue, entryId);
  return queue ? withCurrent(shared.wire, queue) : null;
}

/** Removes entries; says whether the current one went. */
export function removeFromSharedQueue(
  shared: SharedQueue,
  entryIds: readonly number[],
): {
  shared: SharedQueue;
  currentRemoved: boolean;
} | null {
  const before = currentEntry(shared.queue)?.id;
  const next = editSharedQueue(shared, { type: "remove", entryIds });
  if (!next) {
    return null;
  }
  return {
    shared: next,
    currentRemoved: before !== undefined && entryIds.includes(before),
  };
}

export const PlaybackQueuePageRequestSchema = z.object({
  /** Where the page starts; omitted, at the current entry. */
  offset: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_QUEUE_PAGE).default(50),
});

/** An entry of the queue, as those read it that do not build the queue themselves. */
export const PlaybackQueueEntrySchema = z.object({
  /** Where the entry stands in the whole queue. */
  index: z.int().nonnegative(),
  /** What entry commands such as removeEntries name. */
  entryId: EntryIdSchema,
  trackId: TrackIdSchema,
  /** Queued with play next or add to queue, rather than part of the context. */
  user: z.boolean(),
});

/** A page of the queue in playing order, as the CLI and agents read it. */
export const PlaybackQueuePageSchema = z.object({
  context: PlaybackContextSchema.nullable(),
  /** How many entries the queue has. */
  total: z.int().nonnegative(),
  /** The index of the current entry, or -1. */
  currentIndex: z.int().min(-1),
  offset: z.int().nonnegative(),
  entries: z.array(PlaybackQueueEntrySchema),
});

export type PlaybackQueuePageRequest = z.input<typeof PlaybackQueuePageRequestSchema>;
export type PlaybackQueueEntry = z.infer<typeof PlaybackQueueEntrySchema>;
export type PlaybackQueuePage = z.infer<typeof PlaybackQueuePageSchema>;

/** A page of a queue; without an offset it starts at the current entry. */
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
