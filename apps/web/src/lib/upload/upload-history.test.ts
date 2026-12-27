import { describe, expect, it } from "vite-plus/test";

import type { UploadIntent } from "#lib/offline/db.ts";

import {
  completedUploadHistoryUpdate,
  DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT,
  hiddenCompletedUploadCount,
  hiddenWaitingUploadCount,
  visibleUploadIntents,
} from "./upload-history.ts";

function intent(id: string, status: UploadIntent["status"]): UploadIntent {
  return {
    id,
    filename: `${id}.flac`,
    mediaType: "audio/flac",
    file: status === "completed" ? null : new Blob(),
    status,
    loaded: status === "completed" ? 1 : 0,
    total: 1,
    error: null,
    sourceId: null,
    sourceFileId: null,
    bundleCommitted: true,
    kind: "audio",
    cueBinding: null,
    cueReference: null,
    textEncoding: null,
    checkpoint: null,
    createdAt: `2026-07-31T00:00:0${id}.000Z`,
    order: 0,
  };
}

describe("upload history visibility", () => {
  const intents = [
    intent("0", "uploading"),
    intent("1", "completed"),
    intent("2", "failed"),
    intent("3", "completed"),
    intent("4", "completed"),
    intent("5", "completed"),
  ];

  it("always shows actionable entries and only recent completed history by default", () => {
    expect(visibleUploadIntents(intents, false).map(({ id }) => id)).toEqual([
      "5",
      "4",
      "3",
      "2",
      "0",
    ]);
    expect(hiddenCompletedUploadCount(intents)).toBe(1);
    expect(DEFAULT_COMPLETED_UPLOAD_HISTORY_LIMIT).toBe(3);
  });

  it("shows all metadata-only history on request", () => {
    expect(visibleUploadIntents(intents, true)).toEqual(intents.toReversed());
  });

  it("caps displayed queued uploads to the next WAITING_UPLOAD_LIMIT files", () => {
    const waiting = Array.from({ length: 12 }, (_, order) => ({
      ...intent("0", "queued"),
      id: String(order),
      order,
    }));
    expect(visibleUploadIntents(waiting, false).map(({ id }) => id)).toEqual(
      waiting.slice(0, 10).map(({ id }) => id),
    );
    expect(hiddenWaitingUploadCount(waiting)).toBe(2);
  });

  it("releases the local Blob and resumable checkpoint on completion", () => {
    expect(completedUploadHistoryUpdate(42)).toEqual({
      status: "completed",
      loaded: 42,
      file: null,
      checkpoint: null,
    });
  });
});
