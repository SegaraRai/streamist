import { expect, it } from "vite-plus/test";

import type { PublicLibraryEntity } from "../library/public-library.ts";
import { libraryIndexOf } from "./library-index.ts";
import { shuffledItems } from "./views.ts";

const MIDNIGHT = "2026-12-31T00:00:00.000Z";

const album = (id: string, createdAt: string) => ({
  entityType: "album",
  id,
  title: id,
  credits: [],
  tagIds: [],
  createdAt,
});

const before = Array.from({ length: 40 }, (_, index) =>
  album(
    `old-${String(index)}`,
    new Date(Date.parse(MIDNIGHT) - (index + 1) * 60_000).toISOString(),
  ),
);

const picked = (albums: readonly object[]) =>
  shuffledItems(libraryIndexOf(albums as unknown as PublicLibraryEntity[]), "album", {
    seed: "2026-12-31:a",
    before: MIDNIGHT,
    skipNewest: 16,
  });

it("picks the same albums however many are added after the time", () => {
  const newest = new Set(before.slice(0, 16).map(({ id }) => id));
  const albums = picked(before);
  expect(albums).toHaveLength(24);
  expect(albums.some((id) => newest.has(id))).toBe(false);
  for (const count of [1, 16, 50]) {
    const added = Array.from({ length: count }, (_, index) =>
      album(`new-${String(index)}`, new Date(Date.parse(MIDNIGHT) + index * 60_000).toISOString()),
    );
    expect(picked([...added, ...before])).toEqual(albums);
  }
});

it("picks nothing from a library that has only the newest albums", () => {
  expect(picked(before.slice(0, 16))).toEqual([]);
});
