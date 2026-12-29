import type { Track } from "@streamist/client";
import type { TrackIdsRequest } from "@streamist/core/playback";
import { expect, it, vi } from "vite-plus/test";

import { RemoteTracks } from "./remote-tracks.svelte.ts";

const track = (id: string, title = id) => ({ id, title }) as Track;

/** A library whose tracks can change, and which counts what is asked of it. */
function library(ids: readonly string[]) {
  const titles = new Map(ids.map((id) => [id, id]));
  const source = {
    tracks: vi.fn(async (asked: readonly string[]) =>
      asked.flatMap((id) => (titles.has(id) ? [track(id, titles.get(id))] : [])),
    ),
    ids: vi.fn(async (request: TrackIdsRequest) => ({
      startedAt: ("startedAt" in request && request.startedAt) || "2024-01-01T00:00:00.000Z",
      ids: [...titles.keys()],
    })),
  };
  return { titles, source, tracks: new RemoteTracks(source) };
}

it("fetches each track once, and knows those that are missing", async () => {
  const { source, tracks } = library(["a", "b"]);
  expect(tracks.track("a")).toBeNull();
  expect(tracks.misses("c")).toBe(false);
  await Promise.all([tracks.fetchTracks(["a", "c", "a"]), tracks.fetchTracks(["a", "b"])]);
  expect(source.tracks.mock.calls).toEqual([[["a", "c"]], [["b"]]]);
  expect(tracks.track("a")?.title).toBe("a");
  expect(tracks.track("c")).toBeNull();
  expect(tracks.misses("c")).toBe(true);
  await tracks.fetchTracks(["a", "b", "c"]);
  expect(source.tracks).toHaveBeenCalledTimes(2);
});

it("shows what it holds until a changed track is fetched again", async () => {
  const { titles, tracks } = library(["a", "b"]);
  tracks.remember([track("a", "from a page"), { id: "b" }]);
  expect(tracks.knows("a")).toBe(true);
  expect(tracks.knows("b")).toBe(false);
  titles.set("a", "renamed");
  tracks.renew();
  expect(tracks.track("a")?.title).toBe("from a page");
  await tracks.fetchTracks(["a"]);
  expect(tracks.track("a")?.title).toBe("renamed");

  titles.delete("a");
  tracks.renew();
  await tracks.fetchTracks(["a"]);
  expect(tracks.misses("a")).toBe(true);
});

it("tries again after a request that failed", async () => {
  const { source, tracks } = library(["a"]);
  source.tracks.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(tracks.fetchTracks(["a"])).rejects.toThrow("Failed to fetch");
  await tracks.fetchTracks(["a"]);
  expect(tracks.track("a")?.title).toBe("a");
});

it("lists a context once until the library changes", async () => {
  const { source, tracks } = library(["a", "b"]);
  const context = { kind: "library", id: null } as const;
  const [first, second] = await Promise.all([
    tracks.fetchContext(context),
    tracks.fetchContext(context),
  ]);
  expect(second).toBe(first);
  expect(tracks.context(context, first)).toEqual(["a", "b"]);
  expect(await tracks.ids({ of: "library" })).toEqual(["a", "b"]);
  expect(source.ids).toHaveBeenCalledTimes(1);

  tracks.renew();
  await tracks.fetchContext(context);
  expect(source.ids).toHaveBeenCalledTimes(2);
  // A queue that another device started has a start of its own.
  await tracks.fetchContext(context, "2023-01-01T00:00:00.000Z");
  expect(source.ids).toHaveBeenLastCalledWith({
    of: "library",
    startedAt: "2023-01-01T00:00:00.000Z",
  });
});

it("does not rely on answers from before a change", async () => {
  let title = "old";
  let ids = ["a"];
  const waiting: (() => void)[] = [];
  const later = <T>(value: T) =>
    new Promise<T>((resolve) => {
      waiting.push(() => {
        resolve(value);
      });
    });
  const tracks = new RemoteTracks({
    tracks: (asked) => later(asked.map((id) => track(id, title))),
    ids: () => later({ startedAt: "2024-01-01T00:00:00.000Z", ids }),
  });
  const before = [tracks.fetchTracks(["a"]), tracks.ids({ of: "library" })];
  title = "new";
  ids = ["a", "b"];
  tracks.renew();
  const after = [tracks.fetchTracks(["a"]), tracks.ids({ of: "library" })];
  expect(waiting).toHaveLength(4);

  waiting[0]!();
  waiting[1]!();
  await Promise.all(before);
  expect(tracks.track("a")?.title).toBe("old");
  expect(tracks.knows("a")).toBe(false);

  waiting[2]!();
  waiting[3]!();
  expect((await Promise.all(after))[1]).toEqual(["a", "b"]);
  expect(tracks.track("a")?.title).toBe("new");
  expect(tracks.knows("a")).toBe(true);
});

it("keeps the newer answer when an older one arrives last", async () => {
  let title = "old";
  const waiting: (() => void)[] = [];
  const tracks = new RemoteTracks({
    tracks: (asked) => {
      const answer = asked.map((id) => track(id, title));
      return new Promise((resolve) => {
        waiting.push(() => {
          resolve(answer);
        });
      });
    },
    ids: async () => ({ startedAt: "", ids: [] }),
  });
  const before = tracks.fetchTracks(["a"]);
  title = "new";
  tracks.renew();
  const after = tracks.fetchTracks(["a"]);
  waiting[1]!();
  await after;
  waiting[0]!();
  await before;
  expect(tracks.track("a")?.title).toBe("new");
});
