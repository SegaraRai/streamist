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
import { Answer } from "#lib/loading/answer.svelte.ts";
import { failureOf, fresh, isReading, type Load } from "#lib/loading/load.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";

const COLLECTION = "collection:";

export interface PartAnswer {
  entities: readonly PublicLibraryEntity[];
  part: LibraryPart;
}

/** Fetches a view, invoking `partly` with partial data before all pages of a large collection finish loading. */
export type ReadView = (
  view: LibraryView,
  signal: AbortSignal,
  partly?: (answer: PartAnswer) => void,
) => Promise<PartAnswer>;

/** Fetches a view from the server, paginating through all tracks for collection views. */
export function serverViews(client: () => ClientContext): ReadView {
  return async function read(view, signal, partly) {
    const { part, entities, revision } = await readPart(client(), view, signal);
    const id = view.startsWith(COLLECTION) ? view.slice(COLLECTION.length) : null;
    const total = id ? (part.creditedTrackCounts[id] ?? part.trackCounts[id] ?? 0) : 0;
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

/** Host callbacks and state required by `RemoteView`. */
export interface ViewHost {
  readonly read: ReadView;
  readonly onfail?: ReportFailure | undefined;
  /** Called with library metadata returned by each response. */
  readonly onanswer?: ((part: LibraryPart) => void) | undefined;
  /** Pending local edits not yet synced to the server. */
  readonly pending: readonly LibraryCommandEnvelope[];
}

/** Cached server view with optimistic pending edits applied on top. */
export class RemoteView extends Answer<WholeContents, LibraryContents> {
  readonly #view: LibraryView;
  readonly #host: ViewHost;
  #base: PartAnswer | null = null;
  /** `#base` with `#edits`. */
  #contents = $state.raw<LibraryContents | null>(null);
  /** Whether additional pages of `#base` are still loading. */
  #partly = $state(false);
  /** Edits that `#base` may not have yet. */
  #edits: readonly LibraryCommandEnvelope[];
  #reading: Promise<void> = Promise.resolve();

  constructor(view: LibraryView, host: ViewHost) {
    super(host.onfail);
    this.#view = view;
    this.#host = host;
    this.#edits = host.pending;
  }

  get state(): Load<WholeContents, LibraryContents> {
    const contents = this.#contents;
    const { reading } = this.turns;
    if (contents) {
      return this.#partly
        ? {
            status: "partial",
            value: contents,
            rest: reading,
          }
        : this.turns.stateOf(asWhole(contents));
    }
    return this.turns.underWay > 0 || this.turns.failed
      ? reading
      : {
          status: "idle",
        };
  }

  get contents(): LibraryContents | null {
    return this.#contents;
  }

  /** Returns the latest complete view data, fetching it if necessary. */
  async whole(): Promise<WholeContents> {
    const now = untrack(() => fresh(this.state));
    if (now) {
      return now;
    }
    if (untrack(() => !this.begun || !isReading(this.state) || this.turns.outdated)) {
      this.refresh();
    }
    for (;;) {
      const reading = this.#reading;
      await reading;
      const state = untrack(() => this.state);
      const failure = failureOf(state);
      if (failure) {
        throw failure.error;
      }
      // A newer fetch may have superseded this one.
      if (state.status === "ready" && reading === this.#reading) {
        return state.value;
      }
    }
  }

  /** Seeds the view with SSR data (either complete or the initial page). */
  prime(answer: PartAnswer, partly: boolean): void {
    this.#show(answer, partly);
    if (!partly) {
      this.settle();
    }
  }

  edited(added: readonly LibraryCommandEnvelope[]): void {
    if (added.length) {
      this.#edits = [...this.#edits, ...added];
      this.#render();
    }
  }

  protected read(): void {
    // The response already includes edits synced before the request started.
    const unsent = new Set(this.#host.pending.map(({ commandId }) => commandId));
    const sent = new Set(
      this.#edits.map(({ commandId }) => commandId).filter((commandId) => !unsent.has(commandId)),
    );
    const show = (answer: PartAnswer, partly: boolean) => {
      this.#edits = this.#edits.filter(({ commandId }) => !sent.has(commandId));
      this.#show(answer, partly);
    };
    this.#reading = this.turns.ask(
      (signal) =>
        this.#host.read(this.#view, signal, (partly) => {
          if (!signal.aborted && !this.#base) {
            show(partly, true);
          }
        }),
      (answer) => {
        show(answer, false);
      },
    );
  }

  #show(answer: PartAnswer, partly: boolean): void {
    this.#base = answer;
    this.#partly = partly;
    this.#render();
    this.#host.onanswer?.(answer.part);
  }

  #render(): void {
    const base = this.#base;
    if (base) {
      this.#contents = libraryContents(
        this.#edits.length ? applyPendingCommands(base.entities, this.#edits) : base.entities,
        base.part,
      );
    }
  }
}
