import type { PublicLibraryEntity } from "@streamist/core/library";
import {
  PART_LIST_LENGTH,
  type KindCounts,
  type LibraryListRequest,
  type LibraryStretch,
  type ListKind,
  type ListOrder,
  type Shuffle,
} from "@streamist/core/library-part";
import { untrack } from "svelte";

import { readList } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { libraryContents, type LibraryContents } from "#lib/library/library-contents.ts";
import { Answer } from "#lib/loading/answer.svelte.ts";
import type { Load } from "#lib/loading/load.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";

/** Page size for list requests (offsets are multiples of this; SSR includes the first page). */
export const STRETCH = PART_LIST_LENGTH;

/** Number of items to prefetch beyond the rendered range to avoid gaps during scrolling. */
const AHEAD = 60;

/** Throttle interval (ms) for fetching visible ranges during scrolling, skipping intermediate positions. */
const DRAW_MS = 80;

/** Maximum concurrent page requests, preventing fast scrolling from queueing stale ranges. */
const AT_ONCE = 4;

/** Parameters identifying a list; changing `query` or `kinds` defines a distinct list. */
export interface ListSubject {
  kinds: readonly ListKind[];
  /** Filter items by search query instead of listing all. */
  query?: string;
  /** Lists in this order instead of the default one. */
  order?: ListOrder;
  /** Set for a menu that shows only the first few and reports failures itself. */
  brief?: true;
  /** Lists items picked at random instead of sorting all of them. */
  shuffle?: Shuffle;
}

/** A single page of list items. */
export interface ListStretch<T> {
  total: number;
  counts?: KindCounts;
  revision: number;
  items: readonly T[];
}

/** Loaded list state paired with the query subject it corresponds to. */
export interface ListAnswer<T, S = ListSubject> {
  subject: S;
  /** Sparse item array; `undefined` entries have not been fetched yet. */
  items: readonly (T | undefined)[];
  counts: KindCounts | null;
}

export type ReadStretch<T, S = ListSubject> = (
  subject: S,
  at: {
    offset: number;
    limit: number;
  },
  signal: AbortSignal,
) => Promise<ListStretch<T>>;

/** Fetches list pages from the server and extracts items from the response. */
export function serverStretches<T extends { id: string }>(
  /** Resolved on each request because state is initialized before the API client is available. */
  client: () => ClientContext,
  pick: (contents: LibraryContents) => readonly T[],
): ReadStretch<T> {
  return async ({ kinds, query, order, shuffle }, at, signal) => {
    const request: LibraryListRequest = {
      kinds,
      ...at,
      ...(query !== undefined && { q: query }),
      ...(order && { order }),
      ...shuffle,
    };
    return stretchOf(await readList(client(), request, signal), pick);
  };
}

/** Extracts the ordered items for a page from the API response. */
export function stretchOf<T extends { id: string }>(
  {
    entities,
    ids,
    total,
    counts,
    revision,
    trackCounts,
    creditedTrackCounts,
    albumCounts,
  }: LibraryStretch & {
    entities: readonly PublicLibraryEntity[];
    revision: number;
  },
  pick: (contents: LibraryContents) => readonly T[],
): ListStretch<T> {
  const items = new Map(
    pick(
      libraryContents(entities, {
        view: "none",
        counts: {
          ...counts,
          // List responses do not contain full library counts.
          tag: 0,
        },
        trackCounts,
        creditedTrackCounts,
        albumCounts,
      }),
    ).map((item) => [item.id, item]),
  );
  return {
    total,
    counts,
    revision,
    items: ids.flatMap((id) => items.get(id) ?? []),
  };
}

/**
 * Server-backed paginated list that tracks total length and caches only fetched pages (`undefined`
 * for unfetched indices).
 */
export class RemoteList<T, S extends object = ListSubject> extends Answer<
  ListAnswer<T, S>,
  ListAnswer<T, S>
> {
  readonly #read: ReadStretch<T, S>;
  readonly #stretch: number;
  #subject: S | null = null;
  #key = $state<string | null>(null);
  /** Cache key for `#answer`, which lags behind while a new subject is loading. */
  #answeredKey = $state<string | null>(null);
  #answer = $state.raw<ListAnswer<T, S> | null>(null);
  /** Page indices that are currently cached or in flight. */
  #asked = new Set<number>();
  #window = { start: 0, end: 0 };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #revision = 0;
  /** Buffered page responses waiting for all in-flight pages of the current batch so visible rows do not flicker blank. */
  #arrived: Map<number, ListStretch<T>> | null = new Map();
  /** Whether incoming pages merge into existing cached items rather than replacing them. */
  #stays = false;
  /** Same merge behavior for the next request batch. */
  #stay = false;

  constructor(
    read: ReadStretch<T, S>,
    {
      subject,
      stretch = STRETCH,
      onfail,
    }: {
      /** Initial query subject used before `open` is called. */
      subject?: S;
      stretch?: number;
      onfail?: ReportFailure | undefined;
    } = {},
  ) {
    super(onfail);
    this.#read = read;
    this.#stretch = stretch;
    if (subject) {
      this.#subject = subject;
      this.#key = JSON.stringify(subject);
    }
  }

  /**
   * Exposes the previous result as partial data while a new subject loads, unless the new request
   * failed.
   */
  get state(): Load<ListAnswer<T, S>, ListAnswer<T, S>> {
    if (this.#key === null) {
      return {
        status: "idle",
      };
    }
    if (this.#answer && this.#key === this.#answeredKey) {
      return this.turns.stateOf(this.#answer);
    }
    const { reading } = this.turns;
    return this.#answer && reading.status === "loading"
      ? {
          status: "partial",
          value: this.#answer,
          rest: reading,
        }
      : reading;
  }

  /**
   * Switches to `subject`, retaining current items until the first page arrives. With `stay`,
   * preserves the scroll position and existing items while refreshing in place.
   */
  open(subject: S, { stay = false }: { stay?: boolean } = {}): void {
    const key = JSON.stringify(subject);
    if (key === untrack(() => this.#key)) {
      // Retry a previously failed list when reopened.
      if (untrack(() => this.turns.failed || this.turns.outdated)) {
        this.refresh();
      }
      return;
    }
    this.#subject = subject;
    this.#key = key;
    if (!stay) {
      this.#window = { start: 0, end: 0 };
    }
    this.#stay = stay;
    this.refresh();
  }

  /** Seeds the list with the initial page from SSR. */
  prime(stretch: ListStretch<T>): void {
    untrack(() => {
      this.settle();
      this.#asked = new Set([0]);
      this.#revision = stretch.revision;
      this.#show([[0, stretch]], []);
      this.#arrived = null;
    });
  }

  /** Refreshes the currently rendered pages, keeping existing items visible until all responses arrive. */
  protected read(): void {
    this.#asked = new Set();
    this.#arrived = new Map();
    this.#revision = 0;
    this.#stays = this.#stay;
    this.#stay = false;
    if (this.#stays) {
      void this.#load(Math.floor(this.#window.start / this.#stretch));
    } else {
      this.#loadWindow();
    }
  }

  protected override released(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Updates the rendered range and fetches any missing pages within the overscan window. */
  draw(start: number, end: number): void {
    this.#window = {
      start,
      end,
    };
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      if (this.turns.underWay < AT_ONCE) {
        this.#loadWindow();
      } else {
        this.draw(this.#window.start, this.#window.end);
      }
    }, DRAW_MS);
  }

  get #items(): readonly (T | undefined)[] {
    return this.#answer?.items ?? [];
  }

  #loadWindow(): void {
    if (this.#answeredKey !== this.#key) {
      // Fetch the first page to determine total list length.
      void this.#load(0);
      return;
    }
    const last = Math.max(0, this.#items.length - 1);
    const from = Math.max(0, this.#window.start - AHEAD);
    const to = Math.min(last, this.#window.end + AHEAD);
    for (
      let index = Math.floor(from / this.#stretch);
      index <= Math.floor(to / this.#stretch);
      index += 1
    ) {
      void this.#load(index);
    }
  }

  async #load(index: number): Promise<void> {
    const subject = this.#subject;
    const asked = this.#asked;
    if (!subject || asked.has(index)) {
      return;
    }
    asked.add(index);
    let answered = false;
    await this.turns.ask(
      (signal) =>
        this.#read(
          subject,
          {
            offset: index * this.#stretch,
            limit: this.#stretch,
          },
          signal,
        ),
      (stretch) => {
        answered = true;
        this.#take(index, stretch);
      },
    );
    if (!answered) {
      // Allow retrying the page if it is rendered again.
      asked.delete(index);
    }
  }

  #take(index: number, stretch: ListStretch<T>): void {
    if (this.#revision !== 0 && stretch.revision !== this.#revision) {
      // The library revision changed in flight, which may have shifted items across page boundaries.
      this.refresh();
      return;
    }
    this.#revision = stretch.revision;
    if (!this.#arrived) {
      this.#show([[index, stretch]], this.#items);
      return;
    }

    this.#arrived.set(index, stretch);
    if (this.turns.underWay > 0) {
      return;
    }
    this.#show(this.#arrived, this.#stays ? this.#items : []);
    this.#arrived = null;
    if (this.#window.end > 0) {
      // The viewport may have scrolled while this page was in flight.
      this.#loadWindow();
    }
  }

  /** Merges pages from the same revision into the cached items. */
  #show(
    stretches: Iterable<readonly [number, ListStretch<T>]>,
    held: readonly (T | undefined)[],
  ): void {
    const [first] = stretches;
    if (!first) {
      return;
    }
    const [, { total, counts }] = first;
    const items = Array.from({ length: total }, (_, at): T | undefined => held[at]);
    for (const [index, stretch] of stretches) {
      for (const [at, item] of stretch.items.entries()) {
        items[index * this.#stretch + at] = item;
      }
    }
    this.#answer = {
      subject: this.#subject!,
      items,
      counts: counts ?? null,
    };
    this.#answeredKey = this.#key;
  }
}
