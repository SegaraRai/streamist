import { describe, expect, it } from "vite-plus/test";

import { chosenRecords, followLibrary, unneededFiles, type OfflineRecord } from "./offline-records";
import type { OfflineTrack } from "./offline-store";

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

  it("queues a saved track again when its playback file was replaced", () => {
    expect(chosenRecords([record(track("a"))], [track("a", "/media/audio/new")], 1)).toHaveLength(
      1,
    );
  });
});

describe("followLibrary", () => {
  const library = (...tracks: OfflineTrack[]) => {
    const map = new Map(tracks.map((value) => [value.id, value]));
    return (id: string) => map.get(id);
  };

  it("leaves records alone that still match", () => {
    expect(followLibrary([record(track("a"))], library(track("a")), 1)).toEqual({
      removed: [],
      changed: [],
    });
  });

  it("drops tracks that left the library and fetches replaced files", () => {
    const plan = followLibrary(
      [record(track("gone")), record(track("a"))],
      library(track("a", "/media/audio/new")),
      7,
    );
    expect(plan.removed).toEqual(["gone"]);
    expect(plan.changed).toEqual([record(track("a", "/media/audio/new"), 7)]);
  });

  it("keeps a track saved while only its artwork changes", () => {
    const changed = track("a", undefined, ["/media/image/b"]);
    expect(followLibrary([record(track("a"))], library(changed), 7).changed).toEqual([
      record(changed),
    ]);
  });
});

describe("unneededFiles", () => {
  it("keeps artwork that another saved track shows", () => {
    expect(
      unneededFiles(
        ["/media/audio/a", "/media/audio/b", "/media/image/a", "/media/image/b"],
        [record(track("a"))],
      ),
    ).toEqual(["/media/audio/b", "/media/image/b"]);
  });
});
