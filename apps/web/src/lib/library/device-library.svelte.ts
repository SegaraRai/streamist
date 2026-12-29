import type { Collection, TagView, Track } from "@streamist/client";
import { artistNameKey, type PublicLibraryEntity } from "@streamist/core/library";
import { sortByNameSimilarity } from "@streamist/core/text";

import type { Load } from "#lib/loading/load.ts";

import { asWhole, type LibraryContents, type WholeContents } from "./library-contents.ts";
import { collectionDetail, collectionsOf } from "./library-query.ts";
import type { LibraryReader, NamedArtist, PlayedRequest } from "./library-reader.ts";

/** Answers from what this device has: the whole library, or what a browser saved of it. */
export class DeviceLibrary implements LibraryReader {
  readonly #contents: () => LibraryContents;
  readonly #tracks = $derived.by(
    () => new Map(this.#contents().tracks.map((track) => [track.id, track])),
  );

  /** Everything there is to choose from is at hand. */
  readonly finder = undefined;

  constructor(contents: () => LibraryContents) {
    this.#contents = contents;
  }

  /** What this device has is all that there is for now. */
  stateOf(): Load<WholeContents> {
    return {
      status: "ready",
      value: asWhole(this.#contents()),
      refresh: null,
    };
  }

  get entities(): readonly PublicLibraryEntity[] {
    return this.#contents().entities;
  }

  track(id: string): Track | null {
    return this.#tracks.get(id) ?? null;
  }

  has(id: string): boolean {
    return this.#tracks.has(id);
  }

  trackIds(request: PlayedRequest): Promise<readonly Track[]> {
    const contents = this.#contents();
    return Promise.resolve(
      request.of === "library"
        ? contents.tracks
        : (collectionDetail(contents, request.id)?.tracks ?? []),
    );
  }

  collectionContents(): Promise<WholeContents> {
    return Promise.resolve(asWhole(this.#contents()));
  }

  entityContents(): Promise<LibraryContents> {
    return Promise.resolve(this.#contents());
  }

  get recentPlaylists(): readonly Collection[] {
    return collectionsOf(this.#contents(), "playlist");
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

  /** The other albums or artists, those with the likest names first. */
  likest(kind: "album" | "artist", id: string): readonly Collection[] {
    const collections = collectionsOf(this.#contents(), kind);
    const subject = collections.find((collection) => collection.id === id);
    const others = collections.filter((collection) => collection !== subject);
    return subject ? sortByNameSimilarity(subject, others) : others;
  }

  allTags(): Promise<readonly TagView[]> {
    return Promise.resolve(this.#contents().tags);
  }

  downloadEntities(): Promise<readonly PublicLibraryEntity[]> {
    return Promise.resolve(this.entities);
  }
}
