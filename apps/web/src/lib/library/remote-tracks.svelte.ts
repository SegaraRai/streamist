import type { Track } from "@streamist/client";
import type { PlaybackContext, TrackIdsRequest } from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";
import type { ListedTrack, TrackFetcher } from "@streamist/player";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

/** Tracks per request. */
const STEP = 200;

/** Tracks kept at hand; those asked for longest ago go first. */
const KEPT_TRACKS = 2_000;

/** Contexts kept, as each may name every track of the library. */
const KEPT_CONTEXTS = 4;

export interface TrackSource {
  /** Reads tracks by ID, leaving out those that are not in the library. */
  tracks(ids: readonly string[]): Promise<readonly Track[]>;
  /** Lists the tracks that playing something plays. */
  ids(request: TrackIdsRequest): Promise<{
    startedAt: string;
    ids: readonly string[];
  }>;
}

const contextKey = ({ kind, id }: PlaybackContext, startedAt: string) =>
  `${kind}:${id ?? ""}:${startedAt}`;

/** Tracks that were fetched one by one from a library that stays on the server, for playback. */
export class RemoteTracks implements TrackFetcher {
  readonly #source: TrackSource;
  /** Null for tracks that are not in the library. */
  readonly #held = new SvelteMap<string, Track | null>();
  #missing = $state.raw<ReadonlySet<string>>(new Set());
  /** Held tracks that may have changed since. */
  #stale = new Set<string>();
  /** Has effects that fetch tracks do so again once the library changed. */
  #renewals = $state(0);
  readonly #coming = new Map<string, Promise<void>>();
  readonly #contexts = new Map<string, readonly TrackId[]>();
  readonly #comingContexts = new Map<string, Promise<string>>();
  /** When the contexts that were last fetched without a start began, by context. */
  readonly #starts = new Map<string, string>();

  constructor(source: TrackSource) {
    this.#source = source;
  }

  track(id: string): Track | null {
    return this.#held.get(id) ?? null;
  }

  /** Whether the library is known not to have the track. */
  misses(id: string): boolean {
    return this.#missing.has(id);
  }

  /** Takes tracks that a page has already, so that playing them does not wait. */
  remember(listed: readonly ListedTrack[]): void {
    const tracks = listed.filter((track): track is Track => "title" in track);
    for (const track of tracks.slice(0, KEPT_TRACKS / 2)) {
      this.#hold(track.id, track);
    }
    this.#trim(new Set(tracks.map(({ id }) => id)));
  }

  /** Has what is held read again when asked for next, after the library changed. */
  renew(): void {
    this.#stale = new Set(untrack(() => [...this.#held.keys()]));
    this.#starts.clear();
    this.#renewals += 1;
  }

  knows(id: string): boolean {
    return this.#renewals >= 0 && untrack(() => this.#held.has(id)) && !this.#stale.has(id);
  }

  async fetchTracks(ids: readonly string[]): Promise<void> {
    const asked = [...new Set(ids)];
    const wanted = asked.filter((id) => !this.#coming.has(id) && !this.knows(id));
    for (let start = 0; start < wanted.length; start += STEP) {
      const step = wanted.slice(start, start + STEP);
      const coming = this.#fetch(step).finally(() => {
        for (const id of step) {
          this.#coming.delete(id);
        }
      });
      for (const id of step) {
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
      coming = this.#fetchContext(context, startedAt).finally(() => {
        this.#comingContexts.delete(key);
      });
      this.#comingContexts.set(key, coming);
    }
    return coming;
  }

  /** Lists the tracks that playing something plays. */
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
    if (startedAt === undefined) {
      this.#starts.set(contextKey(context, ""), start);
    }
    if (this.#contexts.size > KEPT_CONTEXTS) {
      this.#contexts.delete(this.#contexts.keys().next().value!);
    }
    return start;
  }

  async #fetch(ids: readonly string[]): Promise<void> {
    const found = new Map((await this.#source.tracks(ids)).map((track) => [track.id, track]));
    const missing = new Set(this.#missing);
    for (const id of ids) {
      const track = found.get(id) ?? null;
      this.#hold(id, track);
      if (track) {
        missing.delete(id);
      } else {
        missing.add(id);
      }
    }
    if (missing.size !== this.#missing.size || ids.some((id) => !found.has(id))) {
      this.#missing = missing;
    }
  }

  #hold(id: string, track: Track | null): void {
    this.#held.set(id, track);
    this.#stale.delete(id);
  }

  #trim(needed: ReadonlySet<string>): void {
    untrack(() => {
      for (const id of this.#held.keys()) {
        if (this.#held.size <= KEPT_TRACKS) {
          return;
        }
        if (!needed.has(id)) {
          this.#held.delete(id);
        }
      }
    });
  }
}
