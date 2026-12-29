import type { PublicLibraryEntity } from "@streamist/core/library";
import {
  LIST_STRETCH_MAX,
  PART_COLLECTION_TRACKS,
  type LibraryPart,
  type LibraryView,
} from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { untrack } from "svelte";

import { readList, readPart } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import {
  asWhole,
  libraryContents,
  type LibraryContents,
  type WholeContents,
} from "#lib/library/library-contents.ts";
import { applyPendingCommands } from "#lib/library/pending-commands.ts";
import type { Load } from "#lib/loading/load.ts";
import { Turns, type ReportFailure } from "#lib/loading/turns.svelte.ts";

/** Views kept so that returning to one shows it at once, while it is read again. */
const KEPT_VIEWS = 8;

const COLLECTION = "collection:";

export interface PartAnswer {
  entities: readonly PublicLibraryEntity[];
  part: LibraryPart;
}

/** Reads a view, telling `partly` what is there before the tracks of a long collection are. */
export type ReadView = (
  view: LibraryView,
  signal: AbortSignal,
  partly?: (answer: PartAnswer) => void,
) => Promise<PartAnswer>;

/** Reads a view from the server; that of a collection with all of its tracks. */
export function serverViews(client: () => ClientContext): ReadView {
  return async function read(view, signal, partly) {
    const { part, entities, revision } = await readPart(client(), view, signal);
    const id = view.startsWith(COLLECTION) ? view.slice(COLLECTION.length) : null;
    const total = id ? (part.creditedTrackCounts?.[id] ?? part.trackCounts[id] ?? 0) : 0;
    if (!id || total <= PART_COLLECTION_TRACKS) {
      return {
        part,
        entities,
      };
    }
    partly?.({
      part,
      entities,
    });
    const all = new Map(entities.map((entity) => [entity.id as string, entity]));
    for (let offset = PART_COLLECTION_TRACKS; offset < total; offset += LIST_STRETCH_MAX) {
      const more = await readList(
        client(),
        {
          kinds: ["track"],
          in: id,
          offset,
          limit: LIST_STRETCH_MAX,
        },
        signal,
      );
      if (more.revision !== revision) {
        // The library changed in between, which may have moved tracks across the requests.
        return read(view, signal, partly);
      }
      for (const entity of more.entities) {
        all.set(entity.id, entity);
      }
    }
    return {
      part,
      entities: [...all.values()],
    };
  };
}

/** What the page of a view shows of a library that stays on the server. */
export class RemotePart {
  readonly #read: ReadView;
  readonly #turns: Turns;
  #view = $state<LibraryView | null>(null);
  #base = $state.raw<
    | (PartAnswer & {
        view: LibraryView;
        /** Whether more of it is on its way. */
        partly: boolean;
      })
    | null
  >(null);
  /** Edits that `#base` may not have yet, which it shows already. */
  #edits = $state.raw<readonly LibraryCommandEnvelope[]>([]);
  readonly #kept = new Map<LibraryView, PartAnswer>();
  #unsent: ReadonlySet<string> = new Set();

  readonly #contents = $derived.by(() => {
    const base = this.#base;
    return base
      ? libraryContents(
          this.#edits.length ? applyPendingCommands(base.entities, this.#edits) : base.entities,
          base.part,
        )
      : null;
  });

  constructor(read: ReadView, onfail?: ReportFailure) {
    this.#read = read;
    this.#turns = new Turns(onfail);
  }

  /** What there is of `view`. The first tracks of a long collection come before the others. */
  stateOf(view: LibraryView): Load<WholeContents, LibraryContents> {
    const contents = this.#contents;
    if (contents && this.#base?.view === view) {
      return this.#base.partly
        ? {
            status: "partial",
            value: contents,
            rest: this.#turns.reading,
          }
        : this.#turns.stateOf(asWhole(contents));
    }
    return this.#view === view
      ? this.#turns.reading
      : {
          status: "idle",
        };
  }

  /** What is shown, of whatever view. */
  get contents(): LibraryContents | null {
    return this.#contents;
  }

  open(view: LibraryView): void {
    if (view === untrack(() => this.#view)) {
      if (untrack(() => this.#turns.failed || this.#turns.outdated)) {
        void this.#load();
      }
      return;
    }
    this.#view = view;
    const kept = this.#kept.get(view);
    if (kept) {
      this.#base = {
        ...kept,
        view,
        partly: false,
      };
    }
    void this.#load();
  }

  /** Notes that the library changed: opened again, a view is read again. */
  outdate(): void {
    this.#turns.outdate();
    this.#kept.clear();
  }

  /** Reads the view again, after the library changed. */
  refresh(): void {
    if (untrack(() => this.#view)) {
      void this.#load();
    }
  }

  close(): void {}

  /** Shows the edits that wait to be sent. */
  edited(pending: readonly LibraryCommandEnvelope[]): void {
    const known = new Set(this.#edits.map(({ commandId }) => commandId));
    const added = pending.filter(({ commandId }) => !known.has(commandId));
    this.#unsent = new Set(pending.map(({ commandId }) => commandId));
    if (added.length) {
      this.#edits = [...this.#edits, ...added];
    }
  }

  async #load(): Promise<void> {
    const view = untrack(() => this.#view)!;
    this.#turns.start();
    // The answer has the edits that were sent before it was asked for.
    const sent = new Set(
      untrack(() => this.#edits)
        .map(({ commandId }) => commandId)
        .filter((commandId) => !this.#unsent.has(commandId)),
    );
    const show = (answer: PartAnswer, partly: boolean) => {
      this.#base = {
        ...answer,
        view,
        partly,
      };
      this.#edits = this.#edits.filter(({ commandId }) => !sent.has(commandId));
    };
    await this.#turns.ask(
      (signal) =>
        this.#read(view, signal, (partly) => {
          if (!signal.aborted && this.#base?.view !== view) {
            show(partly, true);
          }
        }),
      (answer) => {
        show(answer, false);
        if (!this.#turns.outdated) {
          this.#kept.delete(view);
          this.#kept.set(view, answer);
          if (this.#kept.size > KEPT_VIEWS) {
            this.#kept.delete(this.#kept.keys().next().value!);
          }
        }
      },
    );
  }
}
