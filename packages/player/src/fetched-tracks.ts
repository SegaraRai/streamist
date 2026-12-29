import type { Track } from "@streamist/client/library";
import type { PlaybackContext, TrackIdsRequest } from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";

import type { Cell, NewCell } from "./cell.ts";
import type { ListedTrack } from "./commands.ts";
import type { TrackFetcher } from "./environment.ts";

/** Maximum number of cached playback contexts, since each may contain all track IDs in the library. */
const KEPT_CONTEXTS = 4;

export interface TrackSource {
  /** Reads tracks by ID, leaving out those that are not in the library. */
  tracks(ids: readonly string[]): Promise<readonly Track[]>;
  /** Returns the ordered track IDs for a playback source. */
  ids(request: TrackIdsRequest): Promise<{
    startedAt: string;
    ids: readonly string[];
  }>;
}

const contextKey = ({ kind, id }: PlaybackContext, startedAt: string) =>
  `${kind}:${id ?? ""}:${startedAt}`;

export interface FetchedTracksOptions {
  /** Tracks per request. */
  readonly step: number;
  /** Maximum number of tracks cached in memory (LRU eviction). */
  readonly kept: number;

  // Reactive state primitives for UI bindings.
  readonly cell: NewCell;
  readonly map: <K, V>() => Map<K, V>;
  /** Executes a read without subscribing to reactive updates. */
  readonly untrack: <T>(read: () => T) => T;
}

/** On-demand cache of tracks fetched from a remote library for playback. */
export class FetchedTracks implements TrackFetcher {
  readonly #source: TrackSource;
  readonly #options: FetchedTracksOptions;
  /** Null for tracks that are not in the library. */
  readonly #held: Map<string, Track | null>;
  readonly #missing: Cell<ReadonlySet<string>>;
  /** Held tracks that may have changed since. */
  #stale = new Set<string>();
  /** Reactive counter bumped on library changes to re-trigger track-fetching effects. */
  readonly #renewals: Cell<number>;
  /** Monotonic generation counter for invalidating in-flight requests after a library change. */
  #generation = 0;
  readonly #coming = new Map<string, Promise<void>>();
  readonly #contexts = new Map<string, readonly TrackId[]>();
  readonly #comingContexts = new Map<string, Promise<string>>();
  /** Maps each context key to the `startedAt` timestamp of its latest unpinned fetch. */
  readonly #starts = new Map<string, string>();

  constructor(source: TrackSource, options: FetchedTracksOptions) {
    this.#source = source;
    this.#options = options;
    this.#held = options.map();
    this.#missing = options.cell<ReadonlySet<string>>(new Set());
    this.#renewals = options.cell(0);
  }

  track(id: string): Track | null {
    return this.#held.get(id) ?? null;
  }

  /** Whether the library is known not to have the track. */
  misses(id: string): boolean {
    return this.#missing.value.has(id);
  }

  /** Seeds the cache with tracks already loaded by the page to avoid a fetch delay on playback. */
  remember(listed: readonly ListedTrack[]): void {
    const tracks = listed.filter((track): track is Track => "title" in track);
    for (const track of tracks.slice(0, this.#options.kept / 2)) {
      this.#hold(track.id, track);
    }
    this.#trim(new Set(tracks.map(({ id }) => id)));
  }

  /** Marks cached tracks as stale after a library change so they are re-fetched on next access. */
  renew(): void {
    this.#stale = new Set(this.#options.untrack(() => [...this.#held.keys()]));
    this.#starts.clear();
    // In-flight responses may be stale, so new requests should not coalesce with them.
    this.#generation += 1;
    this.#coming.clear();
    this.#comingContexts.clear();
    this.#renewals.value += 1;
  }

  knows(id: string): boolean {
    return (
      this.#renewals.value >= 0 &&
      this.#options.untrack(() => this.#held.has(id)) &&
      !this.#stale.has(id)
    );
  }

  async fetchTracks(trackIds: readonly string[]): Promise<void> {
    const asked = [...new Set(trackIds)];
    const wanted = asked.filter((id) => !this.#coming.has(id) && !this.knows(id));
    const { step } = this.#options;
    for (let start = 0; start < wanted.length; start += step) {
      const ids = wanted.slice(start, start + step);
      const coming: Promise<void> = this.#fetch(ids).finally(() => {
        for (const id of ids) {
          if (this.#coming.get(id) === coming) {
            this.#coming.delete(id);
          }
        }
      });
      for (const id of ids) {
        this.#coming.set(id, coming);
      }
    }
    await Promise.all(new Set(asked.flatMap((id) => this.#coming.get(id) ?? [])));
    this.#trim(new Set(asked));
  }

  context(context: PlaybackContext, startedAt: string): readonly TrackId[] | undefined {
    return this.#contexts.get(contextKey(context, startedAt));
  }

  fetchContext(context: PlaybackContext, startedAt?: string): Promise<string> {
    const start = startedAt ?? this.#starts.get(contextKey(context, ""));
    if (start && this.#contexts.has(contextKey(context, start))) {
      return Promise.resolve(start);
    }
    const key = contextKey(context, startedAt ?? "");
    let coming = this.#comingContexts.get(key);
    if (!coming) {
      const asked: Promise<string> = this.#fetchContext(context, startedAt).finally(() => {
        if (this.#comingContexts.get(key) === asked) {
          this.#comingContexts.delete(key);
        }
      });
      this.#comingContexts.set(key, asked);
      coming = asked;
    }
    return coming;
  }

  /** Returns the ordered track IDs for a playback source. */
  async ids(request: TrackIdsRequest): Promise<readonly string[]> {
    if (request.of === "library" || request.of === "artist") {
      const context = {
        kind: request.of,
        id: request.of === "artist" ? request.id : null,
      };
      return this.context(context, await this.fetchContext(context)) ?? [];
    }
    return (await this.#source.ids(request)).ids;
  }

  async #fetchContext(context: PlaybackContext, startedAt?: string): Promise<string> {
    const since = startedAt === undefined ? {} : { startedAt };
    if (context.kind !== "library" && (context.kind !== "artist" || context.id === null)) {
      return startedAt ?? new Date().toISOString();
    }
    const generation = this.#generation;
    const answer = await this.#source.ids(
      context.kind === "library"
        ? {
            of: "library",
            ...since,
          }
        : {
            of: "artist",
            id: context.id!,
            ...since,
          },
    );
    const start = startedAt ?? answer.startedAt;
    this.#contexts.set(contextKey(context, start), answer.ids as readonly TrackId[]);
    if (startedAt === undefined && generation === this.#generation) {
      this.#starts.set(contextKey(context, ""), start);
    }
    if (this.#contexts.size > KEPT_CONTEXTS) {
      this.#contexts.delete(this.#contexts.keys().next().value!);
    }
    return start;
  }

  async #fetch(ids: readonly string[]): Promise<void> {
    const generation = this.#generation;
    const found = new Map((await this.#source.tracks(ids)).map((track) => [track.id, track]));
    if (generation !== this.#generation) {
      // The library changed while this request was in flight; cache the results as stale placeholders only.
      for (const [id, track] of found) {
        if (!this.#options.untrack(() => this.#held.has(id))) {
          this.#held.set(id, track);
          this.#stale.add(id);
        }
      }
      return;
    }
    const missing = new Set(this.#missing.value);
    for (const id of ids) {
      const track = found.get(id) ?? null;
      this.#hold(id, track);
      if (track) {
        missing.delete(id);
      } else {
        missing.add(id);
      }
    }
    if (missing.size !== this.#missing.value.size || ids.some((id) => !found.has(id))) {
      this.#missing.value = missing;
    }
  }

  #hold(id: string, track: Track | null): void {
    this.#held.set(id, track);
    this.#stale.delete(id);
  }

  #trim(needed: ReadonlySet<string>): void {
    this.#options.untrack(() => {
      for (const id of this.#held.keys()) {
        if (this.#held.size <= this.#options.kept) {
          return;
        }
        if (!needed.has(id)) {
          this.#held.delete(id);
        }
      }
    });
  }
}
