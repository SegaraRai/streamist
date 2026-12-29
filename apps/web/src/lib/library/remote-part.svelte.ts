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
import { libraryContents, type LibraryContents } from "#lib/library/library-contents.ts";
import { applyPendingCommands } from "#lib/library/pending-commands.ts";
import type { ReportFailure } from "#lib/library/remote-list.svelte.ts";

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
  readonly #onfail: ReportFailure | undefined;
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
  #abort = new AbortController();
  /** Counts the changes of the library that were told, which of them was read for, and answered. */
  #changes = 0;
  #readFor = 0;
  #answered = 0;
  /** Whether the server could not be read the last time. What was read before is still shown. */
  failed = $state(false);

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
    this.#onfail = onfail;
  }

  /** What `view` shows, or null until it is read. */
  contentsOf(view: LibraryView): LibraryContents | null {
    return this.#base?.view === view ? this.#contents : null;
  }

  /** The same, unless the library changed since it was read. */
  latest(view: LibraryView): LibraryContents | null {
    return this.#answered === this.#changes ? this.contentsOf(view) : null;
  }

  /** Whether all of `view` is there. */
  isWhole(view: LibraryView): boolean {
    return this.#base?.view === view && !this.#base.partly;
  }

  /** What is shown, of whatever view. */
  get contents(): LibraryContents | null {
    return this.#contents;
  }

  open(view: LibraryView): void {
    if (view === untrack(() => this.#view)) {
      if (untrack(() => this.failed) || this.#readFor !== this.#changes) {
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
    this.#changes += 1;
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
    this.#abort.abort();
    const abort = new AbortController();
    this.#abort = abort;
    this.failed = false;
    const changes = this.#changes;
    this.#readFor = changes;
    // The answer has the edits that were sent before it was asked for.
    const sent = new Set(
      untrack(() => this.#edits)
        .map(({ commandId }) => commandId)
        .filter((commandId) => !this.#unsent.has(commandId)),
    );
    const show = (answer: PartAnswer, partly: boolean) => {
      if (abort.signal.aborted) {
        return;
      }
      this.#base = {
        ...answer,
        view,
        partly,
      };
      this.#edits = this.#edits.filter(({ commandId }) => !sent.has(commandId));
    };
    try {
      const answer = await this.#read(view, abort.signal, (partly) => {
        if (this.#base?.view !== view) {
          show(partly, true);
        }
      });
      show(answer, false);
      if (!abort.signal.aborted && changes === this.#changes) {
        this.#answered = changes;
        this.#kept.delete(view);
        this.#kept.set(view, answer);
        if (this.#kept.size > KEPT_VIEWS) {
          this.#kept.delete(this.#kept.keys().next().value!);
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        this.#onfail?.(error);
        this.failed = true;
      }
    }
  }
}
