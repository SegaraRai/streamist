import { entityKey, type PublicLibraryEntity } from "@streamist/core/library";

import type { StoredEntity } from "./db.ts";
import { savedEntities } from "./saved-entities.ts";

/** Tracks per request; their playlists come with all entries. */
const STEP = 200;

export interface SavedLibraryStorage {
  read(): Promise<PublicLibraryEntity[]>;
  replace(records: readonly StoredEntity[]): Promise<void>;
}

/**
 * What a browser keeps of the library to show and play saved tracks while it is offline: the tracks
 * with their albums, artists, tags and playlists.
 */
export class SavedLibrary {
  readonly #storage: SavedLibraryStorage;
  readonly #readAround: (trackIds: readonly string[]) => Promise<readonly PublicLibraryEntity[]>;
  /** Changes run one after the other, as each builds on what the last one left. */
  #work: Promise<unknown> = Promise.resolve();

  entities = $state.raw<readonly PublicLibraryEntity[]>([]);

  constructor(
    storage: SavedLibraryStorage,
    /** Reads tracks from the server with everything around them, leaving out those that are gone. */
    readAround: (trackIds: readonly string[]) => Promise<readonly PublicLibraryEntity[]>,
  ) {
    this.#storage = storage;
    this.#readAround = readAround;
  }

  /** Takes what this device keeps, which another tab may have changed. */
  load(): Promise<void> {
    return this.#next(async () => {
      this.entities = await this.#storage.read();
    });
  }

  /** Keeps exactly these tracks, reading only those that are new. */
  keep(trackIds: readonly string[]): Promise<void> {
    return this.#next(async () => {
      const wanted = new Set(trackIds);
      const held = new Set(this.#trackIds());
      const added = trackIds.filter((id) => !held.has(id));
      if (added.length === 0 && held.size === wanted.size) {
        return;
      }
      const all = new Map(this.entities.map((entity) => [entity.id as string, entity]));
      for (const entity of await this.#read(added)) {
        all.set(entity.id, entity);
      }
      await this.#replace(savedEntities([...all.values()], (id) => wanted.has(id)));
    });
  }

  /** Reads all of it again, and returns the IDs of the tracks that the library still has. */
  refresh(trackIds: readonly string[]): Promise<ReadonlySet<string>> {
    return this.#next(async () => {
      const entities = await this.#read(trackIds);
      const wanted = new Set(trackIds);
      await this.#replace(savedEntities(entities, (id) => wanted.has(id)));
      return new Set(this.#trackIds());
    });
  }

  #trackIds(): string[] {
    return this.entities.flatMap(({ entityType, id }) => (entityType === "track" ? [id] : []));
  }

  async #read(trackIds: readonly string[]): Promise<PublicLibraryEntity[]> {
    const entities = new Map<string, PublicLibraryEntity>();
    for (let start = 0; start < trackIds.length; start += STEP) {
      for (const entity of await this.#readAround(trackIds.slice(start, start + STEP))) {
        entities.set(entity.id, entity);
      }
    }
    return [...entities.values()];
  }

  async #replace(entities: readonly PublicLibraryEntity[]): Promise<void> {
    await this.#storage.replace(
      entities.map((value) => ({
        key: entityKey(value.entityType, value.id),
        value,
      })),
    );
    this.entities = entities;
  }

  #next<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#work.then(change);
    this.#work = done.catch(() => {});
    return done;
  }
}
