import type { PublicLibraryEntity } from "@streamist/core/library";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import * as api from "#lib/api.ts";
import { ClientContext } from "#lib/client-context.svelte.ts";

import { libraryContents } from "./library-contents.ts";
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

const noCounts = { album: 0, artist: 0, playlist: 0, track: 0 };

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

/** Has the server answer every view with a tag of this name. */
function answerTag(name: string): void {
  vi.mocked(api.readPart).mockImplementation(async (_client, view) => ({
    entities: [tag(name)],
    part: { view, counts: noCounts, trackCounts: {} },
    revision: 1,
  }));
}

const tagNames = (server: ServerLibrary) =>
  server.contentsOf("settings").tags.map(({ name }) => name);

beforeEach(() => {
  vi.resetAllMocks();
});

it("reads tags once for all that show them, and again after a change", async () => {
  answerTag("Rain");
  const { server } = library();
  server.readTags();
  server.readTags();
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Rain"]));
  expect(api.readPart).toHaveBeenCalledTimes(1);

  answerTag("Snow");
  server.changed();
  server.readTags();
  // What was shown stays until the answer is there.
  expect(tagNames(server)).toEqual(["Rain"]);
  await vi.waitFor(() => expect(tagNames(server)).toEqual(["Snow"]));
  expect(api.readPart).toHaveBeenCalledTimes(2);
});

it("shows what the page came with until the library changes", () => {
  const { server } = library();
  server.seed = libraryContents([tag("Rain")]);
  expect(tagNames(server)).toEqual(["Rain"]);
  server.changed();
  expect(tagNames(server)).toEqual([]);
});

it("shows what the page came with where the server fails, and tells of it for pages", async () => {
  const failure = new TypeError("Failed to fetch");
  vi.mocked(api.readPart).mockRejectedValue(failure);
  const { server, onfail } = library();
  server.seed = libraryContents([tag("Rain")]);
  server.page.open("home");
  await vi.waitFor(() => expect(onfail).toHaveBeenCalledWith(failure));
  expect(server.contentsOf("home").tags).toHaveLength(1);
});

it("asks for the tracks to play, and tells of artists it found", async () => {
  vi.mocked(api.readTrackIds).mockResolvedValue({ startedAt: AT, ids: ["b", "a"] });
  const artists = [{ id: "x", title: "Aoi", aliases: [], credits: 2 }];
  vi.mocked(api.readArtistsNamed).mockResolvedValue(artists);
  const { server, onartists } = library();
  expect(await server.trackIds({ of: "album", id: TAG })).toEqual([{ id: "b" }, { id: "a" }]);
  expect(await server.artistsNamed(["aoi"])).toEqual(artists);
  expect(onartists).toHaveBeenCalledWith(artists);
});
