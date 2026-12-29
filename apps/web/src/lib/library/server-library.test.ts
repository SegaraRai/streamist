import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryView } from "@streamist/core/library-part";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import * as api from "#lib/api.ts";
import { ClientContext } from "#lib/client-context.svelte.ts";
import { failureOf, fresh, shown } from "#lib/loading/load.ts";

import { STRETCH } from "./remote-list.svelte.ts";
import { ServerLibrary } from "./server-library.svelte.ts";

vi.mock("#lib/api.ts", () => ({
  readArtistsNamed: vi.fn(),
  readEntities: vi.fn(),
  readList: vi.fn(),
  readPart: vi.fn(),
  readSimilar: vi.fn(),
  readTrackIds: vi.fn(),
}));

const TAG = "0198ad68-0e00-7000-8000-000000000001";
const AT = "2024-01-01T00:00:00.000Z";

const tag = (name: string) =>
  ({
    entityType: "tag",
    id: TAG,
    name,
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
  }) as unknown as PublicLibraryEntity;

const noCounts = { album: 0, artist: 0, playlist: 0, track: 0, tag: 0 };

function library() {
  const onfail = vi.fn();
  const onartists = vi.fn();
  const server = new ServerLibrary({
    client: new ClientContext({ account: null, profile: null, prefix: "" }),
    onfail,
    onartists,
  });
  return { server, onfail, onartists };
}

const tagPart = (view: LibraryView) => ({
  view,
  counts: noCounts,
  trackCounts: {},
  albumCounts: {},
  creditedTrackCounts: {},
});

/** Configures the mock server to return a tag with the given name for every view. */
function answerTag(name: string): void {
  vi.mocked(api.readPart).mockImplementation(async (_client, view) => ({
    entities: [tag(name)],
    part: tagPart(view),
    revision: 1,
  }));
}

const stateOf = (server: ServerLibrary, view: LibraryView) => server.view(view).state;

const tagNames = (server: ServerLibrary) =>
  (shown(stateOf(server, "settings"))?.tags ?? []).map(({ name }) => name);

beforeEach(() => {
  vi.resetAllMocks();
});

it("deduplicates tag requests across views and re-fetches after a library change", async () => {
  answerTag("Rain");
  const { server } = library();
  server.view("settings").hold();
  server.view("settings").hold();
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Rain"]));
  expect(api.readPart).toHaveBeenCalledTimes(1);

  answerTag("Snow");
  server.changed();
  // Keep the previous data visible until the refresh completes.
  expect(tagNames(server)).toEqual(["Rain"]);
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Snow"]));
  expect(api.readPart).toHaveBeenCalledTimes(2);
});

it("fetches subscribed and prefetched views, but not passive cache reads", () => {
  answerTag("Rain");
  const { server } = library();
  const home = server.view("home");
  expect(home.state.status).toBe("idle");
  expect(server.collections({ kinds: ["album"] }).state.status).toBe("idle");
  expect(api.readPart).not.toHaveBeenCalled();
  expect(api.readList).not.toHaveBeenCalled();
  home.ahead();
  expect(home.state.status).toBe("loading");
  home.hold();
  expect(api.readPart).toHaveBeenCalledTimes(1);
});

it("reuses SSR data without re-fetching until the library changes", async () => {
  const { server } = library();
  server.prime([tag("Rain")], tagPart("settings"), 1);
  const release = server.view("settings").hold();
  expect(fresh(stateOf(server, "settings"))).not.toBeNull();
  expect(server.counts).toEqual(noCounts);
  expect(api.readPart).not.toHaveBeenCalled();

  release();
  server.changed();
  expect(tagNames(server)).toEqual(["Rain"]);
  expect(api.readPart).not.toHaveBeenCalled();
  answerTag("Snow");
  server.view("settings").hold();
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Snow"]));
});

it("seeds a list with the initial SSR page and fetches subsequent pages", async () => {
  const { server } = library();
  const id = (index: number) => `0198ad68-0e00-7000-8000-${String(index).padStart(12, "0")}`;
  const playlist = (index: number) =>
    ({
      entityType: "playlist",
      id: id(index),
      title: `Set ${String(index)}`,
      description: "",
      entries: [],
      artwork: null,
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    }) as unknown as PublicLibraryEntity;
  const begun = Array.from({ length: STRETCH }, (_, index) => playlist(index));
  const counts = { ...noCounts, playlist: 500 };
  const part = {
    ...tagPart("playlists"),
    counts,
    lists: [{ kinds: ["playlist" as const], ids: begun.map((each) => each.id) }],
  };
  // The order is that of the list, not of the entities.
  server.prime(begun.toReversed(), part, 7);
  const list = server.collections({ kinds: ["playlist"] });
  const release = list.hold();
  const { items } = shown(list.state)!;
  expect(items).toHaveLength(500);
  expect(items[1]?.title).toBe("Set 1");
  expect(api.readList).not.toHaveBeenCalled();
  expect(server.glimpse(id(3))?.title).toBe("Set 3");

  vi.mocked(api.readList).mockImplementation(async (_client, { offset, limit }) => ({
    entities: Array.from({ length: limit }, (_, index) => playlist(offset + index)),
    ids: Array.from({ length: limit }, (_, index) => id(offset + index)),
    total: 500,
    counts,
    revision: 7,
    trackCounts: {},
    creditedTrackCounts: {},
    albumCounts: {},
  }));
  list.draw(100, 110);
  await vi.waitFor(() => expect(shown(list.state)?.items[105]?.title).toBe("Set 105"));
  expect(shown(list.state)?.items[1]?.title).toBe("Set 1");
  expect(new Set(vi.mocked(api.readList).mock.calls.map(([, { offset }]) => offset))).toEqual(
    new Set([STRETCH]),
  );
  release();
});

it("keeps the orders of a list apart, and seeds the one that SSR sent", () => {
  const { server } = library();
  const album = {
    entityType: "album",
    id: TAG,
    title: "First",
    credits: [],
    discs: [],
    tagIds: [],
    revision: 1,
    createdAt: AT,
    updatedAt: AT,
  } as unknown as PublicLibraryEntity;
  const part = {
    ...tagPart("albums"),
    counts: {
      ...noCounts,
      album: 1,
    },
    lists: [
      {
        kinds: ["album" as const],
        order: "released" as const,
        ids: [TAG],
      },
    ],
  };
  server.prime([album], part, 1);
  const titles = (order?: "released" | "title") =>
    shown(server.collections({ kinds: ["album"], ...(order && { order }) }).state)?.items.map(
      (item) => item?.title,
    );
  expect(titles("released")).toEqual(["First"]);
  expect(titles("title")).toBeUndefined();
  expect(titles()).toBeUndefined();
});

it("retains SSR data on refresh failure and reports page errors", async () => {
  const failure = new TypeError("Failed to fetch");
  vi.mocked(api.readPart).mockRejectedValue(failure);
  const { server, onfail } = library();
  server.prime([tag("Rain")], tagPart("home"), 1);
  server.view("home").hold();
  server.changed();
  await vi.waitFor(() => expect(onfail).toHaveBeenCalledWith(failure));
  expect(shown(stateOf(server, "home"))?.tags).toHaveLength(1);
});

it("fetches playback tracks and reports discovered artists", async () => {
  vi.mocked(api.readTrackIds).mockResolvedValue({ startedAt: AT, ids: ["b", "a"] });
  const artists = [{ id: "x", title: "Aoi", aliases: [], credits: 2 }];
  vi.mocked(api.readArtistsNamed).mockResolvedValue(artists);
  const { server, onartists } = library();
  expect(await server.trackIds({ of: "album", id: TAG })).toEqual([{ id: "b" }, { id: "a" }]);
  expect(await server.artistsNamed(["aoi"])).toEqual(artists);
  expect(onartists).toHaveBeenCalledWith(artists);
});

it("names the artists of albums to merge into, which tell those of the same title apart", async () => {
  const stamps = { revision: 1, createdAt: AT, updatedAt: AT };
  const same = ["x", "y"].map((id) => ({ id, title: "Best" }));
  vi.mocked(api.readSimilar).mockResolvedValue({ total: 2, collections: same });
  vi.mocked(api.readEntities).mockResolvedValue(
    ["y", "x"].flatMap((id) => [
      { entityType: "artist", id: `artist-${id}`, name: `Band ${id}`, aliases: [], ...stamps },
      {
        entityType: "album",
        id,
        title: "Best",
        credits: [{ artistId: `artist-${id}`, role: "primary" }],
        discs: [],
        tagIds: [],
        ...stamps,
      },
    ]) as unknown as PublicLibraryEntity[],
  );
  const { server } = library();
  expect(await server.mergeTargets("album", TAG)).toEqual([
    { id: "x", title: "Best", artist: "Band x" },
    { id: "y", title: "Best", artist: "Band y" },
  ]);
  expect(api.readEntities).toHaveBeenCalledWith(expect.anything(), ["x", "y"], "names");
});

it("retains cached data when refresh fails and preserves library counts", async () => {
  answerTag("Rain");
  const { server, onfail } = library();
  server.view("home").hold();
  await vi.waitFor(() => expect(shown(stateOf(server, "home"))?.tags).toHaveLength(1));
  vi.mocked(api.readPart).mockRejectedValue(new Error("500"));
  server.changed();
  await vi.waitFor(() => expect(onfail).toHaveBeenCalled());
  expect(failureOf(stateOf(server, "home"))).not.toBeNull();
  expect(shown(stateOf(server, "home"))?.tags).toHaveLength(1);
  expect(server.counts).toEqual(noCounts);
});

it("retries fetching tags for subsequent subscribers after a failure", async () => {
  vi.mocked(api.readPart).mockRejectedValueOnce(new Error("500"));
  const { server } = library();
  server.view("settings").hold();
  await vi.waitFor(() => expect(stateOf(server, "settings").status).toBe("failed"));
  answerTag("Rain");
  server.view("settings").hold();
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Rain"]));
});
