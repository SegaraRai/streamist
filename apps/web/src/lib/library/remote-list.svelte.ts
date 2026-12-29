import type { KindCounts, LibraryListRequest, ListKind } from "@streamist/core/library-part";
import { untrack } from "svelte";

import { readList } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { libraryContents, type LibraryContents } from "#lib/library/library-contents.ts";
import type { Load, Loadable } from "#lib/loading/load.ts";
import { Turns, type ReportFailure } from "#lib/loading/turns.svelte.ts";

/** Items per request, which start at multiples of it. */
export const STRETCH = 100;

/** How far beyond what is drawn to read, so that slow scrolling meets no gaps. */
const AHEAD = 60;

/** While scrolling, what is drawn is read this often; what passes in between is skipped. */
const DRAW_MS = 80;

/** Requests under way at a time, so that scrolling fast does not queue up what has passed. */
const AT_ONCE = 4;

/** What a list holds; another `query` or other `kinds` make another list. */
export interface ListSubject {
  kinds: readonly ListKind[];
  /** Lists what a search finds instead of everything. */
  query?: string;
  /** Lists what was changed last first. */
  order?: "recent";
}

/** A stretch of a list as pages show it. */
export interface ListStretch<T> {
  total: number;
  counts?: KindCounts;
  revision: number;
  items: readonly T[];
}

/** What a list shows, and which subject that answers. */
export interface ListAnswer<T, S = ListSubject> {
  subject: S;
  /** Those that are `undefined` were not drawn yet. */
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

/** Reads stretches from the server, picking the items out of what came with them. */
export function serverStretches<T extends { id: string }>(
  /** Asked for with each request, as state is made before its client is known. */
  client: () => ClientContext,
  pick: (contents: LibraryContents) => readonly T[],
): ReadStretch<T> {
  return async ({ kinds, query, order }, at, signal) => {
    const request: LibraryListRequest = {
      kinds,
      ...at,
      ...(query !== undefined && { q: query }),
      ...(order && { order }),
    };
    const { entities, ids, total, counts, revision, ...tracked } = await readList(
      client(),
      request,
      signal,
    );
    const items = new Map(
      pick(
        libraryContents(entities, {
          view: "none",
          counts: {
            ...counts,
            // Lists have none, and tell nothing of the library.
            tag: 0,
          },
          ...tracked,
        }),
      ).map((item) => [item.id, item]),
    );
    return {
      total,
      counts,
      revision,
      items: ids.flatMap((id) => items.get(id) ?? []),
    };
  };
}

/**
 * A list that stays on the server: it knows how long it is, and holds only the stretches that were
 * drawn. What it does not hold yet is `undefined`.
 */
export class RemoteList<T, S extends object = ListSubject> implements Loadable {
  readonly #read: ReadStretch<T, S>;
  readonly #stretch: number;
  readonly #turns: Turns;
  #subject: S | null = null;
  #key = $state<string | null>(null);
  /** The key of what `#answer` answers, which trails behind while another subject is read. */
  #answeredKey = $state<string | null>(null);
  #answer = $state.raw<ListAnswer<T, S> | null>(null);
  /** Indexes of the stretches that are held or on their way. */
  #asked = new Set<number>();
  #window = { start: 0, end: 0 };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #revision = 0;
  /** Answers that wait for the others of their turn, so that no row that is drawn goes blank. */
  #arrived: Map<number, ListStretch<T>> | null = new Map();
  /** Whether the first answers leave the other items as they are. */
  #stays = false;

  constructor(
    read: ReadStretch<T, S>,
    { stretch = STRETCH, onfail }: { stretch?: number; onfail?: ReportFailure } = {},
  ) {
    this.#turns = new Turns(onfail);
    this.#read = read;
    this.#stretch = stretch;
  }

  /**
   * While another subject is read, the last answer stands in for it as a part. Where that cannot be
   * read, the last answer would only mislead.
   */
  readonly #state = $derived.by((): Load<ListAnswer<T, S>, ListAnswer<T, S>> => {
    if (this.#key === null) {
      return {
        status: "idle",
      };
    }
    if (this.#answer && this.#key === this.#answeredKey) {
      return this.#turns.stateOf(this.#answer);
    }
    const { reading } = this.#turns;
    return this.#answer && reading.status === "loading"
      ? {
          status: "partial",
          value: this.#answer,
          rest: reading,
        }
      : reading;
  });

  get state(): Load<ListAnswer<T, S>, ListAnswer<T, S>> {
    return this.#state;
  }

  /**
   * Shows `subject`, keeping what is shown until its first items arrive. With `stay`, the list shows
   * the same items in another light: it stays where it is, and they are shown until they are read.
   */
  open(subject: S, { stay = false }: { stay?: boolean } = {}): void {
    const key = JSON.stringify(subject);
    // Opened again, a list that could not be read is tried again.
    if (key === untrack(() => this.#key) && !untrack(() => this.#turns.failed)) {
      untrack(() => {
        if (this.#turns.outdated) {
          this.refresh();
        }
      });
      return;
    }
    this.#subject = subject;
    this.#key = key;
    this.#restart();
    this.#stays = stay;
    if (!stay) {
      this.#window = { start: 0, end: 0 };
    }
    void this.#load(Math.floor(this.#window.start / this.#stretch));
  }

  /** Notes that the library changed: opened again, the list is read again. */
  outdate(): void {
    this.#turns.outdate();
  }

  /** Reads what is drawn again, after the library changed. What is shown stays until all of it is there. */
  refresh(): void {
    if (this.#subject) {
      this.#restart();
      this.#stays = false;
      this.#loadWindow();
    }
  }

  retry(): void {
    this.refresh();
  }

  /** Tells what is drawn, so that it and what is near it is read. */
  draw(start: number, end: number): void {
    this.#window = {
      start,
      end,
    };
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      if (this.#turns.underWay < AT_ONCE) {
        this.#loadWindow();
      } else {
        this.draw(this.#window.start, this.#window.end);
      }
    }, DRAW_MS);
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  get #items(): readonly (T | undefined)[] {
    return this.#answer?.items ?? [];
  }

  #restart(): void {
    this.#turns.start();
    this.#asked = new Set();
    this.#arrived = new Map();
    this.#revision = 0;
  }

  #loadWindow(): void {
    if (this.#answeredKey !== this.#key) {
      // The first stretch tells how long the list is.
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
    await this.#turns.ask(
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
      // Drawing it again tries again.
      asked.delete(index);
    }
  }

  #take(index: number, stretch: ListStretch<T>): void {
    if (this.#revision !== 0 && stretch.revision !== this.#revision) {
      // The library changed in between, which may have moved items across stretches.
      this.refresh();
      return;
    }
    this.#revision = stretch.revision;
    if (!this.#arrived) {
      this.#show([[index, stretch]], this.#items);
      return;
    }

    this.#arrived.set(index, stretch);
    if (this.#turns.underWay > 0) {
      return;
    }
    this.#show(this.#arrived, this.#stays ? this.#items : []);
    this.#arrived = null;
    if (this.#window.end > 0) {
      // It may have been scrolled on while this was on its way.
      this.#loadWindow();
    }
  }

  /** Shows stretches of the same revision, along with what is held. */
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
