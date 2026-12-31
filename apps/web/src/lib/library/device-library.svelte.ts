import type { Collection, Track } from "@streamist/client";
import { artistNameKey, type PublicLibraryEntity } from "@streamist/core/library";
import { itemsInOrder, libraryIndexOf, shuffledItems } from "@streamist/core/library-part";
import type { SearchReadings } from "@streamist/core/search";
import { sortByNameSimilarity } from "@streamist/core/text";

import type { Kept } from "#lib/loading/answers.svelte.ts";
import type { Load } from "#lib/loading/load.ts";
import { Loaded } from "#lib/loading/loaded.svelte.ts";

import { asWhole, type LibraryContents } from "./library-contents.ts";
import { collectionDetail, collectionsOf } from "./library-query.ts";
import type {
  CollectionSubject,
  KeptList,
  KeptView,
  LibraryCounts,
  LibraryReader,
  ListItems,
  NamedArtist,
  PlayedRequest,
  TrackSubject,
} from "./library-reader.ts";
import { kindCounts, searchContents } from "./search-contents.ts";

const readSearchReadings = async (): Promise<SearchReadings> =>
  (await import("./search-readings.ts")).searchReadings;

const ready = <T>(value: T): Load<T> => ({
  status: "ready",
  value,
  refresh: null,
});

/** Wraps locally available data as a loaded `ViewAnswer` without fetching or caching. */
function kept<T>(state: () => Load<T>, needs?: Loaded<SearchReadings>) {
  const load = () => {
    void needs?.load(readSearchReadings);
  };
  return {
    get state() {
      return state();
    },
    retry: load,
    hold() {
      if (needs?.state.status !== "ready") {
        load();
      }
      return () => {};
    },
    draw() {},
  } satisfies Kept<T> & Pick<KeptList<unknown>, "draw">;
}

/** Library reader backed by local device data (full library on native, or offline-saved subset in browsers). */
export class DeviceLibrary implements LibraryReader {
  readonly #contents: () => LibraryContents;
  /** Search index; built lazily because it is larger than the rest of the state. */
  readonly #readings = new Loaded<SearchReadings>();
  readonly #tracks = $derived.by(
    () => new Map(this.#contents().tracks.map((track) => [track.id, track])),
  );

  /** All collections are available locally, so no remote search is needed. */
  readonly finder = undefined;

  constructor(contents: () => LibraryContents) {
    this.#contents = contents;
  }

  /** Local data is already complete; refresh is a no-op. */
  view(): KeptView {
    const contents = this.#contents;
    const now = () => asWhole(contents());
    return {
      ...kept(() => ready(now())),
      ahead() {},
      whole: () => Promise.resolve(now()),
    };
  }

  tracks({ query }: TrackSubject): KeptList<Track> {
    return this.#list(query, () => this.#contents().tracks);
  }

  collections({ kinds, query, order, shuffle }: CollectionSubject): KeptList<Collection> {
    return this.#list(query, () => {
      const collections = this.#contents().collections.filter(({ kind }) => kinds.includes(kind));
      const inOrder = (ids: readonly string[]) => {
        const byId = new Map(collections.map((collection) => [collection.id, collection]));
        return ids.flatMap((id) => byId.get(id) ?? []);
      };
      if (shuffle) {
        const entities = libraryIndexOf(this.#contents().entities);
        return inOrder(kinds.flatMap((kind) => shuffledItems(entities, kind, shuffle)));
      }
      if (order) {
        const entities = libraryIndexOf(this.#contents().entities);
        return inOrder(
          kinds.flatMap((kind) => itemsInOrder(entities, kind, order).map(({ id }) => id)),
        );
      }
      return collections;
    });
  }

  /** Returns all items in `all`, or the subset matching the search query. */
  #list<T extends Track | Collection>(
    query: string | undefined,
    all: () => readonly T[],
  ): KeptList<T> {
    return kept(
      (): Load<ListItems<T>> => {
        if (query === undefined) {
          return ready({
            items: all(),
            counts: this.counts,
          });
        }
        const readings = this.#readings.state;
        switch (readings.status) {
          case "failed":
            return readings;

          case "ready": {
            const found = searchContents(this.#contents(), query, readings.value);
            const wanted = new Set<object>(all());
            return ready({
              items: [...found.collections, ...found.tracks].filter((item): item is T =>
                wanted.has(item),
              ),
              counts: found.counts,
            });
          }

          default:
            return {
              status: "loading",
            };
        }
      },
      query === undefined ? undefined : this.#readings,
    );
  }

  get counts(): LibraryCounts {
    const contents = this.#contents();
    return {
      ...kindCounts(contents),
      tag: contents.tags.length,
    };
  }

  readonly #entities = $derived.by(
    () => new Map(this.#contents().entities.map((entity) => [entity.id as string, entity])),
  );

  get entities(): ReadonlyMap<string, PublicLibraryEntity> {
    return this.#entities;
  }

  glimpse(id: string): Collection | undefined {
    return this.#contents().collections.find((collection) => collection.id === id);
  }

  track(id: string): Track | null {
    return this.#tracks.get(id) ?? null;
  }

  has(id: string): boolean {
    return this.#tracks.has(id);
  }

  async trackIds(request: PlayedRequest): Promise<readonly Track[]> {
    const contents = this.#contents();
    switch (request.of) {
      case "library":
        return contents.tracks;

      case "search":
        return searchContents(contents, request.q, await readSearchReadings()).tracks;

      default:
        return collectionDetail(contents, request.id)?.tracks ?? [];
    }
  }

  entityContents(): Promise<LibraryContents> {
    return Promise.resolve(this.#contents());
  }

  artistsNamed(names: readonly string[]): Promise<readonly NamedArtist[]> {
    const contents = this.#contents();
    const wanted = new Set(names.map(artistNameKey));
    const counts = new Map<string, number>();
    for (const { credits } of [...collectionsOf(contents, "album"), ...contents.tracks]) {
      for (const id of new Set(credits?.map(({ artistId }) => artistId))) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return Promise.resolve(
      collectionsOf(contents, "artist").flatMap(({ id, title, aliases = [] }) =>
        [title, ...aliases].some((name) => wanted.has(artistNameKey(name)))
          ? [
              {
                id,
                title,
                aliases,
                credits: counts.get(id) ?? 0,
              },
            ]
          : [],
      ),
    );
  }

  mergeTargets(kind: "album" | "artist", id: string): Promise<readonly Collection[]> {
    return Promise.resolve(this.likest(kind, id));
  }

  /** Returns other albums or artists ranked by name similarity. */
  likest(kind: "album" | "artist", id: string): readonly Collection[] {
    const collections = collectionsOf(this.#contents(), kind);
    const subject = collections.find((collection) => collection.id === id);
    const others = collections.filter((collection) => collection !== subject);
    return subject ? sortByNameSimilarity(subject, others) : others;
  }

  downloadEntities(): Promise<readonly PublicLibraryEntity[]> {
    return Promise.resolve(this.#contents().entities);
  }
}
