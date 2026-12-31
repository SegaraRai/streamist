import type { PublicLibraryEntity } from "@streamist/core/library";
import { describe, expect, it } from "vite-plus/test";

import { viewLibrary } from "./library-view.ts";

const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const artist = (id: string, name: string, sortName: string | null = null) =>
  ({
    entityType: "artist",
    id,
    name,
    sortName,
    aliases: [],
    description: "",
    createdAt: at(0),
    updatedAt: at(0),
  }) as unknown as PublicLibraryEntity;
const album = (id: string, title: string, minute: number) =>
  ({
    entityType: "album",
    id,
    title,
    credits: [],
    releaseDate: null,
    discs: [],
    tagIds: [],
    createdAt: at(minute),
    updatedAt: at(minute),
  }) as unknown as PublicLibraryEntity;

describe("viewLibrary", () => {
  const entities = [
    artist("a1", "Zebra"),
    artist("a2", "abba"),
    artist("a3", "The Band", "Band"),
    artist("a4", "Track 10"),
    artist("a5", "Track 9"),
    album("b1", "Old", 1),
    album("b2", "New", 3),
    album("b3", "Middle", 2),
  ];
  const order = (kind: string, input: PublicLibraryEntity[]) =>
    viewLibrary(input)
      .collections.filter((collection) => collection.kind === kind)
      .map(({ title }) => title);

  it("orders artists by sort name and albums newest first, whatever order they arrive in", () => {
    for (const input of [entities, entities.toReversed()]) {
      expect(order("artist", input)).toEqual(["abba", "The Band", "Track 9", "Track 10", "Zebra"]);
      expect(order("album", input)).toEqual(["New", "Middle", "Old"]);
    }
  });
});
