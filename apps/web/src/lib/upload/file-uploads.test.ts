import type { PublicJobSummary } from "@streamist/core/ingest";
import { LIMITS } from "@streamist/core/limits";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  FileUploads,
  type FileOwner,
  type FileUpload,
  type FileUploadServer,
  type FileUploadsHost,
} from "./file-uploads.svelte.ts";
import type { UploadCheckpoint } from "./upload.ts";

const album: FileOwner = { type: "album", id: "album" };
const picture = (name: string) => new File(["x"], name);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Lets everything that waits for nothing but promises go on. */
const settled = () => vi.advanceTimersByTimeAsync(0);

/**
 * Uploads over a server that answers when a test says so. `images` and `attachments` are what the
 * library has after its next sync.
 */
function open({ stored = 0, transforms = true } = {}) {
  const images = new Map<string, { id: string }>();
  const attachments = new Map<string, { id: string }>();
  const jobs = new Map<string, string>();
  const uploading = new Map<
    string,
    { finish(): void; fail(error: Error): void; options: { resume?: UploadCheckpoint | undefined } }
  >();
  const host = {
    client: {},
    user: { id: "user" },
    imports: {
      uploading: (work: () => Promise<unknown>) => work(),
      commit: vi.fn(async (_sourceId: string, [file]: string[]) => {
        jobs.set(`job-${file!}`, "running");
        return { id: `job-${file!}` } as PublicJobSummary;
      }),
      handOver: async () => {},
      resume: vi.fn(async () => {}),
      convertsLocally: false,
    },
    library: {
      collectionImages: () => Array.from({ length: stored + images.size }),
      albumAttachments: () => [...attachments.values()],
      imageOfFile: (id: string) => images.get(id),
      attachment: (id: string) => attachments.get(id),
    },
    sync: vi.fn(async () => {}),
    refreshMediaReadiness: async () => transforms,
  } as unknown as FileUploadsHost;
  const server = {
    uploadFile: vi.fn((_client, file, onProgress, signal, options = {}) => {
      return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
        onProgress({ phase: "uploading", loaded: 1, total: 4 });
        uploading.set(file.name, {
          options,
          finish() {
            const isAttachment = Boolean(options.attachmentAlbumId);
            if (isAttachment) {
              attachments.set(`attachment-${file.name}`, { id: `attachment-${file.name}` });
            }
            resolve({
              sourceId: `source-${file.name}`,
              sourceFileId: file.name,
              outcome: isAttachment ? "attached" : "stored",
              job: null,
              attachmentId: isAttachment ? `attachment-${file.name}` : null,
            });
          },
          fail: reject,
        });
      });
    }),
    getJobs: vi.fn(async () => ({
      jobs: [...jobs].map(([id, status]) => ({ id, status })),
    })),
    getJob: vi.fn(async (_client: unknown, id: string) => ({ id, status: jobs.get(id) })),
    retryJob: vi.fn(async (_client: unknown, id: string) => {
      jobs.set(id, "running");
    }),
    abortUpload: vi.fn(async () => {}),
  } as unknown as { [Name in keyof FileUploadServer]: ReturnType<typeof vi.fn> };
  const files = new FileUploads(host, server as unknown as Partial<FileUploadServer>);
  const states = () => files.entries.map(({ file, status }) => [file.name, status]);
  return { files, host, server, images, attachments, jobs, uploading, states };
}

it("uploads two at a time, and does not wait for a conversion to go on", async () => {
  const { files, uploading, states } = open();
  files.add(album, [picture("1.png"), picture("2.png"), picture("3.png")]);
  await settled();
  expect(states()).toEqual([
    ["1.png", "uploading"],
    ["2.png", "uploading"],
    ["3.png", "queued"],
  ]);
  expect(files.entries[0]!.progress).toBe(0.25);
  uploading.get("1.png")!.finish();
  await settled();
  expect(states()).toEqual([
    ["1.png", "processing"],
    ["2.png", "uploading"],
    ["3.png", "uploading"],
  ]);
  expect(files.isUploading).toBe(true);
});

it("finds each image by the file it was made from, in whichever order they are done", async () => {
  const { files, uploading, images, jobs, states } = open();
  files.add(album, [picture("1.png"), picture("2.png")]);
  await settled();
  uploading.get("1.png")!.finish();
  uploading.get("2.png")!.finish();
  await settled();
  expect(files.isUploading).toBe(false);
  jobs.set("job-2.png", "succeeded");
  images.set("2.png", { id: "image-2" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(states()).toEqual([
    ["1.png", "processing"],
    ["2.png", "done"],
  ]);
  expect(files.result(files.entries[1]!)).toEqual({ id: "image-2" });
  files.settle(album);
  expect(states()).toEqual([["1.png", "processing"]]);
});

it("waits for a conversion however long it takes, with one request for all", async () => {
  const { files, uploading, server, states } = open();
  files.add(album, [picture("1.png"), picture("2.png")]);
  await settled();
  uploading.get("1.png")!.finish();
  uploading.get("2.png")!.finish();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(states().map(([, status]) => status)).toEqual(["processing", "processing"]);
  expect(server.getJobs.mock.calls.length).toBeLessThan(130);
  expect(server.getJob).not.toHaveBeenCalled();
});

it("keeps the rest going when one fails, and goes on with it from where it was", async () => {
  const { files, uploading, server, states } = open();
  files.add(album, [picture("1.png"), picture("2.png")]);
  await settled();
  const checkpoint = {
    sha256: "a",
    created: { mode: "single", sourceFileId: "f" },
    completedParts: [],
  };
  const { options } = uploading.get("1.png")! as unknown as {
    options: { onCheckpoint(checkpoint: object): void };
  };
  options.onCheckpoint(checkpoint);
  uploading.get("1.png")!.fail(new Error("offline"));
  uploading.get("2.png")!.finish();
  await settled();
  expect(states()).toEqual([
    ["1.png", "failed"],
    ["2.png", "processing"],
  ]);
  const { id, error, retryable } = files.entries[0]!;
  expect({ error, retryable }).toEqual({ error: "offline", retryable: true });

  await files.retry(id);
  await settled();
  expect(uploading.get("1.png")!.options.resume).toEqual(checkpoint);
  // Going on with it does not work either, as when the server forgot it: next it starts over.
  uploading.get("1.png")!.fail(new Error("not found"));
  await settled();
  await files.retry(id);
  await settled();
  expect(uploading.get("1.png")!.options.resume).toBeUndefined();
  expect(server.uploadFile).toHaveBeenCalledTimes(4);
});

it("converts again what is uploaded, without sending it again", async () => {
  const { files, host, uploading, jobs, server, states } = open();
  vi.mocked(host.imports.commit).mockRejectedValueOnce(new Error("busy"));
  files.add(album, [picture("1.png")]);
  await settled();
  uploading.get("1.png")!.finish();
  await settled();
  expect(states()).toEqual([["1.png", "failed"]]);
  const { id } = files.entries[0]!;
  await files.retry(id);
  await settled();
  expect(states()).toEqual([["1.png", "processing"]]);

  jobs.set("job-1.png", "failed");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(files.entries[0]).toMatchObject({ status: "failed", retryable: true });
  await files.retry(id);
  expect(server.retryJob).toHaveBeenCalledWith(host.client, "job-1.png");
  expect(host.imports.resume).toHaveBeenCalledWith("job-1.png");
  expect(states()).toEqual([["1.png", "processing"]]);
  expect(server.uploadFile).toHaveBeenCalledTimes(1);
});

it("does not convert an image that is called off before its conversion starts again", async () => {
  const { files, host, uploading } = open();
  vi.mocked(host.imports.commit).mockRejectedValueOnce(new Error("busy"));
  files.add(album, [picture("1.png")]);
  await settled();
  uploading.get("1.png")!.finish();
  await settled();
  const { id } = files.entries[0]!;
  const retried = files.retry(id);
  await files.remove(id);
  await retried;
  await settled();
  expect(files.entries).toEqual([]);
  expect(host.imports.commit).toHaveBeenCalledTimes(1);
});

it("says so when the server already has the same image", async () => {
  const { files, uploading, jobs } = open();
  files.add(album, [picture("1.png")]);
  await settled();
  uploading.get("1.png")!.finish();
  await settled();
  jobs.set("job-1.png", "succeeded");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(files.entries[0]).toMatchObject({
    status: "failed",
    retryable: false,
    error: { message: "The same image is already here" },
  });
});

it("attaches other files to an album, and lists what it does not take as failed", async () => {
  const { files, uploading, server, states } = open();
  files.add(album, [picture("rip.log"), picture("song.flac"), new File([], "empty.txt")]);
  await settled();
  expect(states()).toEqual([
    ["rip.log", "uploading"],
    ["song.flac", "failed"],
    ["empty.txt", "failed"],
  ]);
  expect(uploading.get("rip.log")!.options).toMatchObject({ attachmentAlbumId: "album" });
  uploading.get("rip.log")!.finish();
  await settled();
  expect(states()[0]).toEqual(["rip.log", "done"]);
  expect(files.result(files.entries[0]!)).toEqual({ id: "attachment-rip.log" });
  expect(server.uploadFile).toHaveBeenCalledTimes(1);

  const artist: FileOwner = { type: "artist", id: "artist" };
  expect(files.add(artist, [picture("rip.log")]).added).toMatchObject([
    { kind: "image", status: "failed", retryable: false },
  ]);
});

it("counts what is on its way against the limit", async () => {
  const { files } = open({ stored: LIMITS.albumImages - 2 });
  expect(files.add(album, [picture("1.png")]).leftOut).toBe(0);
  const { added, leftOut } = files.add(album, [
    picture("2.png"),
    picture("3.png"),
    picture("rip.log"),
  ]);
  expect(added.map(({ name }) => name)).toEqual(["2", "rip.log"]);
  expect(leftOut).toBe(1);
});

it("calls off an upload, there and on the server, but not one that is sent", async () => {
  const { files, uploading, server, states } = open();
  files.add(album, [picture("1.png"), picture("2.png"), picture("3.png")]);
  await settled();
  const [first, second] = files.entries as [FileUpload, FileUpload];
  const { options } = uploading.get("1.png")! as unknown as {
    options: { onCheckpoint(checkpoint: object): void };
  };
  options.onCheckpoint({ sha256: "a", created: { mode: "single", sourceFileId: "f" } });
  await files.remove(first.id);
  await settled();
  expect(server.abortUpload).toHaveBeenCalledWith({}, "f");
  expect(states()).toEqual([
    ["2.png", "uploading"],
    ["3.png", "uploading"],
  ]);
  uploading.get("2.png")!.finish();
  await settled();
  await files.remove(second.id);
  expect(states()[0]).toEqual(["2.png", "processing"]);
});

it("does not upload an image that nothing can convert now", async () => {
  const { files, server } = open({ transforms: false });
  files.add(album, [picture("1.png")]);
  await settled();
  expect(files.entries[0]).toMatchObject({ status: "failed", retryable: true });
  expect(server.uploadFile).not.toHaveBeenCalled();
});
