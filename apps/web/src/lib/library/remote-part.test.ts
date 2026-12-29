import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryView } from "@streamist/core/library-part";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import { RemotePart, type PartAnswer } from "./remote-part.svelte.ts";

const ID = "0198ad68-0e00-7000-8000-000000000001";
const VIEW = `collection:${ID}` as const;

/** A playlist on the server, whose answers wait until `answer` lets them go. */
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
            counts: { album: 0, artist: 0, playlist: 1, track: 0 },
            trackCounts: { [ID]: 0 },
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

const titleOf = (part: RemotePart) => part.contentsOf(VIEW)?.collections[0]?.title;

it("shows an edit at once, and until an answer has it", async () => {
  const { state, read, answer } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  await answer();
  expect(titleOf(part)).toBe("Rain");

  part.edited([rename("1", "Snow")]);
  expect(titleOf(part)).toBe("Snow");
  // This answer may be from before the edit was sent.
  part.refresh();
  await answer();
  expect(titleOf(part)).toBe("Snow");

  // It was sent; what another device did after it shows with the next answer.
  part.edited([]);
  expect(titleOf(part)).toBe("Snow");
  state.title = "Fog";
  part.refresh();
  expect(titleOf(part)).toBe("Snow");
  await answer();
  expect(titleOf(part)).toBe("Fog");
});

it("drops an edit that the server refused", async () => {
  const { read, answer } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  await answer();
  part.edited([rename("1", "Snow")]);
  part.edited([]);
  part.refresh();
  await answer();
  expect(titleOf(part)).toBe("Rain");
});

it("shows a view left before at once, and drops answers for another", async () => {
  const { state, read, answer, waiting } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  await answer();
  part.open("home");
  expect(part.contentsOf("home")).toBeNull();
  const [late] = waiting.splice(0);
  state.title = "Fog";
  part.open(VIEW);
  expect(titleOf(part)).toBe("Rain");
  await answer();
  late!.go();
  await Promise.resolve();
  expect(titleOf(part)).toBe("Fog");
  expect(part.contentsOf("home")).toBeNull();
});

it("tells when the server cannot be read, and recovers", async () => {
  const { read, answer } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  await answer(true);
  await vi.waitFor(() => expect(part.failed).toBe(true));
  expect(read).toHaveBeenCalledTimes(1);
  part.open(VIEW);
  await answer();
  expect(part.failed).toBe(false);
  expect(titleOf(part)).toBe("Rain");
});

it("reads a view again that is opened after a change that nobody showed", async () => {
  const { state, read, answer } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  await answer();
  expect(part.latest(VIEW)).not.toBeNull();
  part.open(VIEW);
  expect(read).toHaveBeenCalledTimes(1);

  state.title = "Fog";
  part.outdate();
  expect(part.latest(VIEW)).toBeNull();
  part.open(VIEW);
  part.open(VIEW);
  expect(read).toHaveBeenCalledTimes(2);
  expect(titleOf(part)).toBe("Rain");
  await answer();
  expect(titleOf(part)).toBe("Fog");
  expect(part.latest(VIEW)).not.toBeNull();
});

it("does not take an answer from before a change for the latest", async () => {
  const { read, answer } = server();
  const part = new RemotePart(read);
  part.open(VIEW);
  part.outdate();
  await answer();
  expect(titleOf(part)).toBe("Rain");
  expect(part.latest(VIEW)).toBeNull();
});
