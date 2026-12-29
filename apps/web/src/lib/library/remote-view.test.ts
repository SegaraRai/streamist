import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import { Answers } from "#lib/loading/answers.svelte.ts";
import { failureOf, fresh, shown } from "#lib/loading/load.ts";

import { RemoteView, type PartAnswer, type ReadView } from "./remote-view.svelte.ts";

const ID = "0198ad68-0e00-7000-8000-000000000001";
const VIEW = `collection:${ID}` as const;

/** Mock server playlist whose responses stay pending until resolved via `answer`. */
function server() {
  const state = { title: "Rain" };
  const waiting: { view: LibraryView; go: (fail?: boolean) => void }[] = [];
  const read = vi.fn(
    (view: LibraryView) =>
      new Promise<PartAnswer>((resolve, reject) => {
        const playlist = {
          entityType: "playlist",
          id: ID,
          title: state.title,
          description: "",
          entries: [],
          artwork: null,
          revision: 1,
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
        } as unknown as PublicLibraryEntity;
        const answer: PartAnswer = {
          entities: [playlist],
          part: {
            view,
            counts: { album: 0, artist: 0, playlist: 1, track: 0, tag: 0 },
            trackCounts: { [ID]: 0 },
            albumCounts: {},
            creditedTrackCounts: {},
          },
        };
        waiting.push({
          view,
          go: (fail) => {
            if (fail) {
              reject(new TypeError("Failed to fetch"));
            } else {
              resolve(answer);
            }
          },
        });
      }),
  );
  const answer = async (fail = false) => {
    for (const { go } of waiting.splice(0)) {
      go(fail);
    }
    await vi.waitFor(() => expect(waiting).toHaveLength(0));
    await Promise.resolve();
  };
  return { state, read, answer, waiting };
}

const rename = (commandId: string, title: string) =>
  ({
    commandId,
    createdAt: "2024-01-02T00:00:00.000Z",
    baseRevision: 1,
    command: { type: "playlist.update", playlistId: ID, patch: { title } },
  }) as unknown as LibraryCommandEnvelope;

/** Test harness mirroring how the library caches views. */
function viewsOf(read: ReadView, onfail?: (error: unknown) => void) {
  const host = { read, onfail, pending: [] as readonly LibraryCommandEnvelope[] };
  const views = new Answers((view: LibraryView) => new RemoteView(view, host));
  return {
    views,
    /** Applies optimistic edits to the view, with `waiting` remaining unsynced. */
    edit: (
      added: readonly LibraryCommandEnvelope[],
      waiting: readonly LibraryCommandEnvelope[],
    ) => {
      host.pending = waiting;
      views.of(VIEW).edited(added);
    },
  };
}

type Views = ReturnType<typeof viewsOf>["views"];

const stateOf = (views: Views, view: LibraryView = VIEW) => views.of(view).state;

const titleOf = (views: Views) => shown(stateOf(views))?.collections[0]?.title;

it("applies an edit immediately and keeps it until included in a server response", async () => {
  const { state, read, answer } = server();
  const { views, edit } = viewsOf(read);
  views.hold(VIEW);
  await answer();
  expect(titleOf(views)).toBe("Rain");

  const snow = rename("1", "Snow");
  edit([snow], [snow]);
  expect(titleOf(views)).toBe("Snow");
  // This answer may be from before the edit was sent.
  views.of(VIEW).refresh();
  await answer();
  expect(titleOf(views)).toBe("Snow");

  // Once synced, subsequent server responses include edits from other devices.
  edit([], []);
  expect(titleOf(views)).toBe("Snow");
  state.title = "Fog";
  views.of(VIEW).refresh();
  expect(titleOf(views)).toBe("Snow");
  await answer();
  expect(titleOf(views)).toBe("Fog");
});

it("reverts an optimistic edit rejected by the server", async () => {
  const { read, answer } = server();
  const { views, edit } = viewsOf(read);
  views.hold(VIEW);
  await answer();
  edit([rename("1", "Snow")], []);
  views.of(VIEW).refresh();
  await answer();
  expect(titleOf(views)).toBe("Rain");
});

it("serves a previously cached view immediately and only re-fetches if the library changed", async () => {
  const { state, read, answer } = server();
  const { views } = viewsOf(read);
  const leave = views.hold(VIEW);
  await answer();
  leave();
  views.hold("home");
  await answer();
  expect(read).toHaveBeenCalledTimes(2);
  views.hold(VIEW)();
  expect(fresh(stateOf(views))).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(2);

  state.title = "Fog";
  views.outdate();
  // Only the one that is shown.
  expect(read.mock.calls.slice(2).map(([view]) => view)).toEqual(["home"]);
  views.hold(VIEW);
  expect(titleOf(views)).toBe("Rain");
  await answer();
  expect(titleOf(views)).toBe("Fog");
});

it("prefetches once and shares the in-flight request when the page mounts", async () => {
  const { read, answer } = server();
  const onfail = vi.fn();
  const { views } = viewsOf(read, onfail);
  views.ahead(VIEW);
  views.ahead(VIEW);
  views.hold(VIEW);
  expect(read).toHaveBeenCalledTimes(1);
  expect(stateOf(views).status).toBe("loading");
  await answer();
  expect(titleOf(views)).toBe("Rain");

  // Nobody waits for this one.
  views.ahead("home");
  await answer(true);
  await vi.waitFor(() => expect(stateOf(views, "home").status).toBe("failed"));
  views.ahead("home");
  expect(onfail).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(2);
  views.hold("home");
  expect(read).toHaveBeenCalledTimes(3);
});

it("evicts unused views from the cache", async () => {
  const { read, answer } = server();
  const { views } = viewsOf(read);
  views.hold(VIEW);
  await answer();
  for (let index = 10; index < 22; index += 1) {
    views.hold(`collection:0198ad68-0e00-7000-8000-0000000000${index}`)();
    await answer();
  }
  const status = (index: number) =>
    stateOf(views, `collection:0198ad68-0e00-7000-8000-0000000000${index}`).status;
  expect(status(10)).toBe("idle");
  expect(status(21)).toBe("ready");
  // Prefetching does not evict previously rendered views.
  for (let index = 30; index < 42; index += 1) {
    views.ahead(`collection:0198ad68-0e00-7000-8000-0000000000${index}`);
    await answer();
  }
  expect(status(21)).toBe("ready");
  expect(status(30)).toBe("idle");
  expect(status(41)).toBe("ready");
  expect(titleOf(views)).toBe("Rain");
});

it("reports fetch failures and recovers on retry", async () => {
  const { read, answer } = server();
  const { views } = viewsOf(read);
  views.hold(VIEW);
  await answer(true);
  await vi.waitFor(() => expect(stateOf(views).status).toBe("failed"));
  expect(read).toHaveBeenCalledTimes(1);
  views.hold(VIEW);
  await answer();
  expect(stateOf(views).status).toBe("ready");
  expect(titleOf(views)).toBe("Rain");
});

it("re-fetches mounted views after a library change", async () => {
  const { state, read, answer } = server();
  const { views } = viewsOf(read);
  views.hold(VIEW);
  await answer();
  expect(fresh(stateOf(views))).not.toBeNull();
  views.hold(VIEW);
  expect(read).toHaveBeenCalledTimes(1);

  state.title = "Fog";
  views.outdate();
  expect(fresh(stateOf(views))).toBeNull();
  views.hold(VIEW);
  expect(read).toHaveBeenCalledTimes(2);
  expect(titleOf(views)).toBe("Rain");
  await answer();
  expect(titleOf(views)).toBe("Fog");
  expect(fresh(stateOf(views))).not.toBeNull();
});

it("does not treat a response from before a change as up to date", async () => {
  const { read, answer } = server();
  const { views } = viewsOf(read);
  views.hold(VIEW)();
  views.outdate();
  await answer();
  expect(titleOf(views)).toBe("Rain");
  expect(fresh(stateOf(views))).toBeNull();
});

it("treats initial paginated tracks as partial until all pages load", async () => {
  const rest = Promise.withResolvers<PartAnswer>();
  const answerOf = (view: LibraryView): PartAnswer => ({
    entities: [],
    part: {
      view,
      counts: { album: 0, artist: 0, playlist: 0, track: 0, tag: 0 },
      trackCounts: {},
      albumCounts: {},
      creditedTrackCounts: {},
    },
  });
  const { views } = viewsOf((view, _signal, partly) => {
    partly?.(answerOf(view));
    return view === "home" ? Promise.resolve(answerOf(view)) : rest.promise;
  });
  // The previous view finished loading completely.
  views.hold("home");
  await vi.waitFor(() => expect(fresh(stateOf(views, "home"))).not.toBeNull());
  views.hold(VIEW);
  expect(stateOf(views)).toMatchObject({ status: "partial", rest: { status: "loading" } });
  expect(fresh(stateOf(views))).toBeNull();
  rest.reject(new Error("500"));
  await vi.waitFor(() => expect(failureOf(stateOf(views))).not.toBeNull());
  expect(stateOf(views).status).toBe("partial");
});

it("fetches remaining tracks for a collection seeded with an initial SSR page", async () => {
  const { read, answer } = server();
  const { views } = viewsOf(read);
  views.of(VIEW).prime(
    {
      entities: [],
      part: {
        view: VIEW,
        counts: { album: 0, artist: 0, playlist: 1, track: 400, tag: 0 },
        trackCounts: { [ID]: 400 },
        albumCounts: {},
        creditedTrackCounts: {},
      },
    },
    true,
  );
  views.ahead(VIEW);
  expect(stateOf(views)).toMatchObject({ status: "partial", rest: { status: "loading" } });
  views.hold(VIEW);
  expect(read).toHaveBeenCalledTimes(1);
  await answer();
  expect(fresh(stateOf(views))).not.toBeNull();
});

it("shares an in-flight request between a dialog and a page, propagating errors to the dialog", async () => {
  const { read, answer } = server();
  const { views } = viewsOf(read);
  views.hold(VIEW);
  const whole = views.of(VIEW).whole();
  expect(read).toHaveBeenCalledTimes(1);
  await answer();
  expect((await whole).collections[0]?.title).toBe("Rain");
  await views.of(VIEW).whole();
  expect(read).toHaveBeenCalledTimes(1);

  views.outdate();
  const again = views.of(VIEW).whole();
  const failed = expect(again).rejects.toThrow("Failed to fetch");
  await answer(true);
  await failed;
  expect(read).toHaveBeenCalledTimes(2);
});
