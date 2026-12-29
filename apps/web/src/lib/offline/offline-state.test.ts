import { beforeEach, expect, it, vi } from "vite-plus/test";

import { createOfflineStore } from "#platform/offline-store";

import { OfflineState, type OfflineHost } from "./offline-state.svelte.ts";
import type { OfflineStore } from "./offline-store.ts";

vi.mock("#platform/offline-store", () => ({
  createOfflineStore: vi.fn(),
}));

/** A device whose store starts, or fails to. */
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

it("reads again what is kept of the tracks that are saved", async () => {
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

it("leaves what is kept alone while it is unknown what is saved", async () => {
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
