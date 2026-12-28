import type { PublicLibraryEntity } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import { savedEntities } from "./saved-entities.ts";
import { SavedLibrary } from "./saved-library.svelte.ts";

const entity = (entityType: string, id: string, values: object = {}) =>
  ({ entityType, id, ...values }) as unknown as PublicLibraryEntity;
const track = (id: string, albumId: string, artistId: string, tagIds: string[] = []) =>
  entity("track", id, { albumId, credits: [{ artistId, role: "primary" }], tagIds });

/** Two albums; the playlist has a track of each. */
const LIBRARY = [
  entity("artist", "mira"),
  entity("artist", "nacre"),
  entity("tag", "calm"),
  entity("tag", "loud"),
  entity("album", "glass", { credits: [{ artistId: "mira", role: "primary" }], tagIds: ["calm"] }),
  entity("album", "paper", { credits: [{ artistId: "nacre", role: "primary" }], tagIds: [] }),
  track("t1", "glass", "mira"),
  track("t2", "glass", "nacre"),
  track("t3", "paper", "nacre", ["loud"]),
  entity("playlist", "mix", {
    entries: [
      { id: "e1", trackId: "t1" },
      { id: "e3", trackId: "t3" },
    ],
  }),
  entity("playlist", "other", { entries: [{ id: "e2", trackId: "t2" }] }),
];

const idsOf = (entities: readonly PublicLibraryEntity[]) =>
  entities.map(({ id }) => id as string).toSorted();

/** A device that keeps what a library on the server has around tracks. */
function setup(kept: readonly PublicLibraryEntity[] = []) {
  let server = [...LIBRARY];
  let stored = [...kept];
  const readAround = vi.fn(async (ids: readonly string[]) =>
    // Whole playlists come with a track, as the server sends them.
    savedEntities(server, (id) => ids.includes(id)).map((found) =>
      server.find(({ id }) => id === found.id)!,
    ),
  );
  const saved = new SavedLibrary(
    {
      read: async () => stored,
      replace: async (records) => {
        stored = records.map(({ value }) => value);
      },
    },
    readAround,
  );
  return {
    saved,
    readAround,
    stored: () => stored,
    remove: (id: string) => {
      server = server.filter((each) => each.id !== id);
    },
  };
}

it("keeps saved tracks with what shows them, and playlists with only these", () => {
  const saved = savedEntities(LIBRARY, (id) => id === "t1");
  expect(idsOf(saved)).toEqual(["calm", "glass", "mira", "mix", "t1"]);
  expect(saved.find(({ id }) => id === "mix")).toMatchObject({
    entries: [{ id: "e1", trackId: "t1" }],
  });
});

it("reads only tracks that are new, and drops what others leave behind", async () => {
  const { saved, readAround, stored } = setup();
  await saved.keep(["t1"]);
  await saved.keep(["t1", "t3"]);
  expect(readAround.mock.calls).toEqual([[["t1"]], [["t3"]]]);
  expect(saved.entities.find(({ id }) => id === "mix")).toMatchObject({
    entries: [{ trackId: "t1" }, { trackId: "t3" }],
  });

  await saved.keep(["t3"]);
  expect(readAround).toHaveBeenCalledTimes(2);
  expect(idsOf(stored())).toEqual(["loud", "mix", "nacre", "paper", "t3"]);
  await saved.keep([]);
  expect(stored()).toEqual([]);
});

it("replaces the whole library that earlier versions kept, and tells which tracks are left", async () => {
  const { saved, stored, remove } = setup(LIBRARY);
  await saved.load();
  remove("t3");
  expect([...(await saved.refresh(["t1", "t3"]))]).toEqual(["t1"]);
  expect(idsOf(stored())).toEqual(["calm", "glass", "mira", "mix", "t1"]);
});

it("keeps what it has when the server cannot be read", async () => {
  const { saved, readAround, stored } = setup();
  await saved.keep(["t1"]);
  readAround.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(saved.refresh(["t1"])).rejects.toThrow("Failed to fetch");
  expect(idsOf(stored())).toContain("t1");
  await saved.keep(["t1", "t2"]);
  expect(idsOf(stored())).toContain("t2");
});
