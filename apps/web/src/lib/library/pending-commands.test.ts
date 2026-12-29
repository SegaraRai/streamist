import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryCommand, LibraryCommandEnvelope } from "@streamist/core/management";
import { expect, it } from "vite-plus/test";

import {
  applyPendingCommands,
  entitiesToEdit,
  isPendingEntry,
  pendingChanges,
  readableCommands,
} from "./pending-commands.ts";

const library = [
  {
    entityType: "album",
    id: "al1",
    title: "Album",
    description: "Notes",
    tagIds: ["g1"],
  },
  {
    entityType: "track",
    id: "t1",
    albumId: "al1",
    title: "One",
    tagIds: ["g1"],
  },
  {
    entityType: "track",
    id: "t2",
    albumId: "al2",
    title: "Two",
    tagIds: [],
  },
  {
    entityType: "tag",
    id: "g1",
    name: "BGM",
  },
  {
    entityType: "attachment",
    id: "at1",
    name: "rip.log",
    albumId: "al1",
  },
  {
    entityType: "playlist",
    id: "p1",
    title: "List",
    entries: [
      {
        id: "e1",
        trackId: "t1",
      },
      {
        id: "e2",
        trackId: "t2",
      },
    ],
  },
] as unknown as PublicLibraryEntity[];

function apply(...commands: object[]) {
  const entities = applyPendingCommands(
    library,
    commands.map(
      (command, index) =>
        ({
          commandId: `c${String(index)}`,
          baseRevision: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
          command: command as LibraryCommand,
        }) as LibraryCommandEnvelope,
    ),
  );
  return new Map<string, Record<string, unknown>>(
    entities.map((entity) => [entity.id, { ...entity }]),
  );
}

const entriesOf = (playlist: Record<string, unknown> | undefined) =>
  (playlist?.entries ?? []) as { id: string; trackId: string }[];
const trackIds = (playlist: Record<string, unknown> | undefined) =>
  entriesOf(playlist).map(({ trackId }) => trackId);

it("projects a playlist created, populated, and renamed offline", () => {
  const playlist = apply(
    { type: "playlist.create", playlistId: "p2", title: "New", trackIds: [] },
    { type: "playlist.tracks.add", playlistId: "p2", trackIds: ["t2", "t1"] },
    { type: "playlist.update", playlistId: "p2", patch: { title: "Newer" } },
  ).get("p2");
  expect(playlist).toMatchObject({ title: "Newer", artwork: null });
  expect(trackIds(playlist)).toEqual(["t2", "t1"]);
  expect(entriesOf(playlist).every(({ id }) => isPendingEntry(id))).toBe(true);
});

it("reorders and removes playlist entries while ignoring missing anchors", () => {
  const reordered = {
    type: "playlist.entries.reorder",
    playlistId: "p1",
    entryId: "e2",
    beforeId: "e1",
  };
  expect(trackIds(apply(reordered).get("p1"))).toEqual(["t2", "t1"]);
  expect(trackIds(apply({ ...reordered, beforeId: "gone" }).get("p1"))).toEqual(["t1", "t2"]);
  const removed = { type: "playlist.entries.remove", playlistId: "p1", entryIds: ["e1"] };
  expect(trackIds(apply(removed).get("p1"))).toEqual(["t2"]);
});

it("updates only fields defined in the patch", () => {
  const album = apply({
    type: "album.update",
    albumId: "al1",
    patch: { title: "Renamed", description: undefined },
  }).get("al1");
  expect(album).toMatchObject({ title: "Renamed", description: "Notes" });
});

it("renames, moves and removes an attachment", () => {
  const changed = apply(
    { type: "attachment.update", attachmentId: "at1", patch: { name: "eac.log" } },
    { type: "attachment.move", attachmentId: "at1", albumId: "al2" },
  );
  expect(changed.get("at1")).toMatchObject({ name: "eac.log", albumId: "al2" });
  expect(apply({ type: "attachment.delete", attachmentId: "at1" }).has("at1")).toBe(false);
});

it("cascades deletions for albums and tags to dependent entities", () => {
  const withoutAlbum = apply({ type: "album.delete", albumId: "al1" });
  expect([...withoutAlbum.keys()]).toEqual(["t2", "g1", "p1"]);
  expect(trackIds(withoutAlbum.get("p1"))).toEqual(["t2"]);
  expect(apply({ type: "tag.delete", tagId: "g1" }).get("t1")).toMatchObject({ tagIds: [] });
});

it("leaves the library unchanged for server-resolved commands like merges", () => {
  const merged = apply({ type: "album.merge", sourceAlbumId: "al1", targetAlbumId: "al2" });
  expect([...merged.values()]).toEqual(library);
});

it("projects artists and albums created offline before syncing", () => {
  const made = apply(
    { type: "artist.create", artistId: "r1", name: "New Artist", aliases: [] },
    {
      type: "album.create",
      albumId: "al3",
      title: "New Album",
      credits: [{ artistId: "r1", role: "primary" }],
      releaseDate: null,
      discs: [],
    },
  );
  expect(made.get("r1")).toMatchObject({ entityType: "artist", name: "New Artist" });
  expect(made.get("al3")).toMatchObject({
    entityType: "album",
    title: "New Album",
    credits: [{ artistId: "r1", role: "primary" }],
  });
});

it("filters out queued commands that do not match the current schema", () => {
  const id = (n: number) => `019fb612-839d-7704-b54e-e95567e5380${String(n)}`;
  const queued = (command: object) => ({
    commandId: id(1),
    userId: id(2),
    baseRevision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    command,
  });
  const known = queued({ type: "tag.create", tagId: id(3), name: "BGM" });
  const old = queued({ type: "playlist.tracks.add", playlistId: id(3), trackId: id(4) });
  expect(readableCommands([old, known])).toEqual([known]);
});

it("computes entity diffs from pending commands and their required entities", () => {
  const at = "2024-01-01T00:00:00.000Z";
  const entity = (value: object) =>
    ({ ...value, createdAt: at, updatedAt: at, revision: 1 }) as unknown as PublicLibraryEntity;
  const track = entity({ entityType: "track", id: "t", albumId: "a", tagIds: ["g"], credits: [] });
  const other = entity({ entityType: "track", id: "u", albumId: "b", tagIds: [], credits: [] });
  const tag = entity({ entityType: "tag", id: "g", name: "Live" });
  const list = entity({
    entityType: "playlist",
    id: "p",
    title: "Set",
    entries: [{ id: "1", trackId: "t" }],
  });
  const pending = [
    { type: "tag.delete", tagId: "g" },
    { type: "track.batchUpdate", trackIds: ["t"], patch: { genre: "Pop" } },
    { type: "playlist.tracks.add", playlistId: "p", trackIds: ["u"] },
    { type: "playlist.create", playlistId: "q", title: "New", trackIds: [] },
  ].map((command, index) => ({
    commandId: String(index),
    createdAt: at,
    baseRevision: 1,
    command,
  })) as unknown as LibraryCommandEnvelope[];

  expect(entitiesToEdit(pending)).toEqual({ ids: ["g", "t", "p", "q"], referred: ["g"] });
  const { entities, deleted } = pendingChanges([track, other, tag, list], pending);
  expect(deleted).toEqual(["g"]);
  expect(entities).toMatchObject([
    { id: "t", tagIds: [], genre: "Pop" },
    { id: "p", entries: [{ trackId: "t" }, { trackId: "u" }] },
    { id: "q", title: "New" },
  ]);
});
