import type { LibraryPart, LibraryListRequest, ListKind } from "@streamist/core/library-part";
import { untrack } from "svelte";

import { readList } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { libraryContents, type LibraryContents } from "#lib/library/library-contents.ts";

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
  counts?: LibraryPart["counts"];
  revision: number;
  items: readonly T[];
}

/** Told of requests that failed. */
export type ReportFailure = (error: unknown) => void;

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
          counts,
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
export class RemoteList<T, S extends object = ListSubject> {
  readonly #read: ReadStretch<T, S>;
  readonly #stretch: number;
  readonly #onfail: ReportFailure | undefined;
  #subject: S | null = null;
  #key = $state<string | null>(null);
  /** Numbers what is on its way, so that answers for an earlier list are dropped. */
  #generation = 0;
  #abort = new AbortController();
  /** Indexes of the stretches that are held or on their way. */
  #asked = new Set<number>();
  #window = { start: 0, end: 0 };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #revision = 0;
  #reading = 0;
  /** Whether the first answer leaves the other items as they are. */
  #stays = false;

  items = $state.raw<readonly (T | undefined)[]>([]);
  counts = $state.raw<LibraryPart["counts"] | null>(null);
  /** The subject that `items` answer, which trails behind while another is read. */
  #shown = $state<string | null>(null);
  failed = $state(false);

  constructor(
    read: ReadStretch<T, S>,
    { stretch = STRETCH, onfail }: { stretch?: number; onfail?: ReportFailure } = {},
  ) {
    this.#onfail = onfail;
    this.#read = read;
    this.#stretch = stretch;
  }

  /** Whether another list was asked for than the one that is shown. */
  get changing(): boolean {
    return this.#key !== this.#shown;
  }

  /** Whether it shows any list yet. */
  get ready(): boolean {
    return this.#shown !== null;
  }

  /**
   * Shows `subject`, keeping what is shown until its first items arrive. With `stay`, the list shows
   * the same items in another light: it stays where it is, and they are shown until they are read.
   */
  open(subject: S, { stay = false }: { stay?: boolean } = {}): void {
    const key = JSON.stringify(subject);
    // Opened again, a list that could not be read is tried again.
    if (key === untrack(() => this.#key) && !untrack(() => this.failed)) {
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

  /** Reads what is drawn again, after the library changed. */
  refresh(): void {
    if (this.#subject) {
      this.#restart();
      this.#loadWindow();
    }
  }

  /** Tells what is drawn, so that it and what is near it is read. */
  draw(start: number, end: number): void {
    this.#window = {
      start,
      end,
    };
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      if (this.#reading < AT_ONCE) {
        this.#loadWindow();
      } else {
        this.draw(this.#window.start, this.#window.end);
      }
    }, DRAW_MS);
  }

  /** Reads the stretch after those held from the start on, for lists that grow at their end. */
  more(): void {
    const next = this.items.indexOf(undefined);
    if (next >= 0) {
      void this.#load(Math.floor(next / this.#stretch));
    }
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #restart(): void {
    this.#generation += 1;
    this.#abort.abort();
    this.#abort = new AbortController();
    this.#asked = new Set();
    this.#revision = 0;
    this.failed = false;
  }

  #loadWindow(): void {
    if (this.#shown !== this.#key) {
      // The first stretch tells how long the list is.
      void this.#load(0);
      return;
    }
    const last = Math.max(0, this.items.length - 1);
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
    if (!subject || this.#asked.has(index)) {
      return;
    }
    this.#asked.add(index);
    const generation = this.#generation;
    const offset = index * this.#stretch;
    this.#reading += 1;
    let stretch;
    try {
      stretch = await this.#read(
        subject,
        {
          offset,
          limit: this.#stretch,
        },
        this.#abort.signal,
      );
    } catch (error) {
      if (generation === this.#generation) {
        this.#onfail?.(error);
        // Drawing it again tries again.
        this.#asked.delete(index);
        this.failed = true;
      }
      return;
    } finally {
      this.#reading -= 1;
    }
    if (generation !== this.#generation) {
      return;
    }
    this.failed = false;
    // The first answer replaces what was shown; the others join it.
    const joins = this.#revision !== 0;
    if (joins && stretch.revision !== this.#revision) {
      // The library changed in between, which may have moved items across stretches.
      this.refresh();
      return;
    }
    this.#revision = stretch.revision;
    const held = joins || this.#stays ? this.items : [];
    const items = Array.from({ length: stretch.total }, (_, at): T | undefined => held[at]);
    for (const [at, item] of stretch.items.entries()) {
      items[offset + at] = item;
    }
    this.items = items;
    this.counts = stretch.counts ?? null;
    this.#shown = this.#key;
    if (!joins && this.#window.end > 0) {
      // It may have been scrolled on while this was on its way.
      this.#loadWindow();
    }
  }
}
