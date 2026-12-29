import type { Collection } from "@streamist/client";
import { expect, it } from "vite-plus/test";

import { collectionOptions } from "./collection-options.svelte.ts";
import { DeviceLibrary } from "./device-library.svelte.ts";
import { NO_LIBRARY, type LibraryContents } from "./library-contents.ts";
import type { CollectionSubject } from "./library-reader.ts";
import type { LibraryState } from "./library-state.svelte.ts";

const collection = (kind: Collection["kind"], id: string, others: Partial<Collection> = {}) =>
  ({
    id,
    kind,
    title: `The ${id}`,
    trackIds: [],
    ...others,
  }) as unknown as Collection;

const ALBUMS = [
  collection("album", "a", { sortTitle: "A", artist: "Mira" }),
  collection("album", "b"),
];
const LISTS = [
  collection("playlist", "p", { updatedAt: "2024-01-01T00:00:00.000Z" }),
  collection("playlist", "q", { updatedAt: "2024-01-02T00:00:00.000Z" }),
];

const device = new DeviceLibrary(() => ({
  ...NO_LIBRARY,
  collections: [...ALBUMS, ...LISTS],
  entities: LISTS.map((list) => ({
    ...list,
    entityType: "playlist",
    entries: [],
  })) as unknown as LibraryContents["entities"],
}));

/** Mock library that either searches locally or delegates to the server. */
const library = (finder?: LibraryState["finder"]) =>
  ({
    finder,
    collectionList: (subject: CollectionSubject) => device.collections(subject),
  }) as unknown as LibraryState;

const idsOf = (options: readonly { id: string }[]) => options.map(({ id }) => id);

it("lists all local collections of a kind except the excluded one", () => {
  const albums = collectionOptions(library(), {
    kind: () => "album",
    detail: ({ artist }) => artist,
  });
  expect(albums.search).toBeUndefined();
  expect(albums.options).toEqual([
    { id: "a", label: "The a", detail: "Mira", keywords: ["A"] },
    { id: "b", label: "The b", detail: undefined, keywords: [] },
  ]);

  const playlists = collectionOptions(library(), {
    kind: () => "playlist",
    exclude: () => "p",
  });
  expect(idsOf(playlists.options)).toEqual(["q"]);
});

it("queries the server when collections are not cached locally", async () => {
  const asked: string[] = [];
  const albums = collectionOptions(
    library(async (kind, query) => {
      asked.push(`${kind} ${query}`);
      return ALBUMS;
    }),
    {
      kind: () => "album",
      exclude: () => "a",
      before: () => [{ id: "new", label: "New" }],
    },
  );
  expect(idsOf(albums.options)).toEqual(["new"]);
  expect(idsOf(await albums.search!("the"))).toEqual(["new", "b"]);
  expect(asked).toEqual(["album the"]);
});

it("shows the provided initial options before any query is typed", () => {
  const albums = collectionOptions(
    library(async () => []),
    {
      kind: () => "album",
      offer: () => [{ id: "near", title: "Near" }],
    },
  );
  expect(idsOf(albums.options)).toEqual(["near"]);
});
