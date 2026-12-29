import { beforeEach, expect, it, vi } from "vite-plus/test";

import { createOfflineStore } from "#platform/offline-store";

import { OfflineState, type OfflineHost } from "./offline-state.svelte.ts";
import type { OfflineStore } from "./offline-store.ts";

vi.mock("#platform/offline-store", () => ({
  createOfflineStore: vi.fn(),
}));

/** Creates an `OfflineState` fixture with a configurable store `start` handler. */
function setup(start: OfflineStore["start"]) {
  const refreshTracks = vi.fn(async () => () => true);
  const store = {
    start,
    stop: vi.fn(),
    update: vi.fn(async () => {}),
  };
  vi.mocked(createOfflineStore).mockReturnValue(store as unknown as OfflineStore);
  const offline = new OfflineState({
    library: {
      status: "ready",
      refreshTracks,
      keepTracks: vi.fn(async () => {}),
    },
    error: null,
  } as unknown as OfflineHost);
  return {
    offline,
    store,
    refreshTracks,
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

it("refreshes metadata for saved and queued tracks", async () => {
  const { offline, store, refreshTracks } = setup(async (listener) => {
    listener.changed({
      saved: [
        {
          id: "one",
          url: "/media/audio/one",
          mediaPath: "",
          images: [],
          bytes: 1,
        },
      ],
      waiting: ["two"],
    });
  });
  await offline.start("user");
  await offline.update();
  expect(refreshTracks).toHaveBeenCalledExactlyOnceWith(["one", "two"], {
    force: false,
  });
  expect(store.update).toHaveBeenCalledTimes(1);
});

it("skips refreshing metadata when offline storage fails to open", async () => {
  const { offline, refreshTracks } = setup(async () => {
    throw new DOMException("The cache cannot be opened", "UnknownError");
  });
  await offline.start("user");
  await offline.update();
  await offline.update({
    force: true,
  });
  expect(offline.available).toBe(false);
  expect(refreshTracks).not.toHaveBeenCalled();
});
