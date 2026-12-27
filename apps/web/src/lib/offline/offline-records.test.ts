import { describe, expect, it } from "vite-plus/test";

import {
  chosenRecords,
  removedTracks,
  unneededFiles,
  type OfflineRecord,
} from "./offline-records.ts";
import type { OfflineTrack } from "./offline-store.ts";

const track = (id: string, url = `/media/audio/${id}`, images = ["/media/image/a"]) => ({
  id,
  url,
  bytes: 10,
  images,
});
const record = (value: OfflineTrack, waitingSince: number | null = null): OfflineRecord => ({
  ...value,
  waitingSince,
});

describe("chosenRecords", () => {
  it("queues each new track once, in the order chosen", () => {
    const chosen = chosenRecords(
      [record(track("saved")), record(track("waiting"), 5)],
      [track("saved"), track("b"), track("a"), track("b"), track("waiting")],
      100,
    );
    expect(chosen.map(({ id, waitingSince }) => [id, waitingSince])).toEqual([
      ["b", 100],
      ["a", 101],
    ]);
  });

  it("queues a saved track again when its playback file or artwork changes", () => {
    expect(chosenRecords([record(track("a"))], [track("a", "/media/audio/new")], 1)).toHaveLength(
      1,
    );
    expect(
      chosenRecords([record(track("a"))], [track("a", "/media/audio/a", ["/media/image/b"])], 1),
    ).toHaveLength(1);
  });
});

describe("removedTracks", () => {
  it("returns only track IDs that are no longer in the library", () => {
    const present = new Set(["a", "b"]);
    expect(
      removedTracks([record(track("gone")), record(track("a")), record(track("b"), 5)], (id) =>
        present.has(id),
      ),
    ).toEqual(["gone"]);
  });
});

describe("unneededFiles", () => {
  it("keeps artwork still referenced by another saved track", () => {
    expect(
      unneededFiles(
        ["/media/audio/a", "/media/audio/b", "/media/image/a", "/media/image/b"],
        [record(track("a"))],
      ),
    ).toEqual(["/media/audio/b", "/media/image/b"]);
  });
});
