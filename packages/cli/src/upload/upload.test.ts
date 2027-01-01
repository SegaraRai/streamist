import { randomUUIDv7 } from "node:crypto";
import { mkdtemp, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { LIMITS } from "@streamist/core/limits";
import { describe, expect, it } from "vite-plus/test";

import type { Api } from "../auth/session.ts";
import { planSources, runLocalRemoteJob, transcodeLocally, uploadFile } from "./upload.ts";

async function folder(files: Record<string, string | Uint8Array>) {
  const directory = await mkdtemp(join(tmpdir(), "streamist-upload-"));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content);
  }
  return directory;
}

/** A FLAC file with one comment and no audio. */
function flac(comment: string) {
  const text = Buffer.from(comment);
  const block = Buffer.alloc(12);
  block.writeUInt32LE(0, 0);
  block.writeUInt32LE(1, 4);
  block.writeUInt32LE(text.length, 8);
  const comments = Buffer.concat([block, text]);
  return Buffer.concat([
    Buffer.from("fLaC"),
    Buffer.from([0, 0, 0, 34]),
    Buffer.alloc(34),
    Buffer.from([0x84, 0, 0, comments.length]),
    comments,
  ]);
}

const cue = (file: string, title = "Album") =>
  `TITLE "${title}"\nPERFORMER "Artist"\nFILE "${file}" WAVE\n  TRACK 01 AUDIO\n    TITLE "One"\n    INDEX 01 00:00:00\n`;

describe("planning import sources", () => {
  const planned = async (path: string, options?: Parameters<typeof planSources>[1]) => {
    const { sources, leftOut, copies, spareCueSheets } = await planSources(path, options);
    return {
      sources: sources.map(({ label, files }) => [label, files.map((file) => basename(file.path))]),
      leftOut: leftOut.map((file) => basename(file)),
      copies: copies.map((file) => basename(file)),
      spareCueSheets: spareCueSheets.map((file) => basename(file)),
    };
  };

  it("plans recognized files in a directory and resolves CUE references", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.wav"),
      "disc.flac": "audio",
      "cover.jpg": "image",
      ".hidden.png": "image",
      "checksums.sfv": "x",
    });
    expect(await planSources(directory)).toEqual({
      sources: [
        {
          label: "Album",
          files: [
            { path: join(directory, "disc.cue"), kind: "cueSheet", textEncoding: "utf-8" },
            { path: join(directory, "cover.jpg"), kind: "image" },
            {
              path: join(directory, "disc.flac"),
              kind: "audio",
              cueFileIndex: 0,
              cueFileName: "disc.wav",
            },
          ],
        },
      ],
      leftOut: [],
      copies: [],
      spareCueSheets: [],
    });
  });

  it("labels sources by album or directory and reports skipped files", async () => {
    const directory = await folder({
      "1.flac": flac("ALBUM=First"),
      "2.flac": flac("ALBUM=Second"),
      "a.cue": cue("a.wav", "A"),
      "a.old.cue": cue("a.wav", ""),
      "a.wav": "audio",
      "a.flac": "audio",
      "b.cue": cue("b.wav", "B"),
      "b.wav": "audio",
      "cover.jpg": "image",
    });
    const discs = [
      ["A", ["a.cue", "a.wav"]],
      ["B", ["b.cue", "b.wav"]],
    ];
    const skipped = {
      leftOut: ["cover.jpg"],
      copies: ["a.flac"],
      spareCueSheets: ["a.old.cue"],
    };
    expect(await planned(directory)).toEqual({
      sources: [...discs, ["First", ["1.flac"]], ["Second", ["2.flac"]]],
      ...skipped,
    });
    expect(await planned(directory, { oneAlbum: true })).toEqual({
      sources: [...discs, [basename(directory), ["1.flac", "2.flac"]]],
      ...skipped,
    });
  });

  it("includes only referenced audio for a single CUE sheet and only matching lyrics for a single audio file", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.wav"),
      "disc.wav": "audio",
      "disc.flac": "audio",
      "disc.log": "log",
      "1.flac": "a",
      "1.LRC": "[00:01.00]One",
      "1.txt": "notes",
      "2.lrc": "other",
    });
    const nothing = {
      leftOut: [],
      copies: [],
      spareCueSheets: [],
    };
    expect(await planned(join(directory, "disc.cue"))).toEqual({
      sources: [["Album", ["disc.cue", "disc.wav"]]],
      ...nothing,
    });
    expect(await planned(join(directory, "1.flac"))).toEqual({
      sources: [["1.flac", ["1.LRC", "1.flac"]]],
      ...nothing,
    });
  });

  it("reports errors for invalid or oversized inputs", async () => {
    const directory = await folder({
      "disc.cue": cue("missing.wav"),
      "cover.jpg": "image",
      "1.flac": "a",
      "1.lrc": "x",
    });
    await expect(planSources(directory)).rejects.toThrow("missing audio for missing.wav");
    await expect(planSources(join(directory, "cover.jpg"))).rejects.toThrow("No CUE sheet");
    await truncate(join(directory, "1.lrc"), LIMITS.textFileBytes + 1);
    await expect(planSources(join(directory, "1.flac"))).rejects.toThrow(
      "1.lrc exceeds the 1 MiB attachment limit",
    );
  });

  it("needs --cue-encoding when the CUE sheet's encoding is unclear", async () => {
    const directory = await folder({ "disc.flac": "audio" });
    // "漢字" in Shift_JIS reads as other ideographs in GBK.
    const title = Buffer.from([0x8a, 0xbf, 0x8e, 0x9a]);
    await writeFile(
      join(directory, "disc.cue"),
      Buffer.concat([Buffer.from('TITLE "'), title, Buffer.from(cue("disc.flac").slice(12))]),
    );
    await expect(planSources(directory)).rejects.toThrow("--cue-encoding");
    const {
      sources: [source],
    } = await planSources(directory, { cueEncoding: "shift_jis" });
    expect(source!.label).toBe("漢字");
    expect(source!.files[0]).toMatchObject({ kind: "cueSheet", textEncoding: "shift_jis" });
  });
});

it("uploads an attachment to its album without a commit", async () => {
  const directory = await folder({ "rip.log": "log" });
  const [albumId, sourceId, sourceFileId, attachmentId] = Array.from({ length: 4 }, () =>
    randomUUIDv7(),
  ) as [string, string, string, string];
  const calls: Array<[string, unknown]> = [];
  const sent: string[] = [];
  const api: Api = {
    asProfile() {
      return this;
    },
    async json(path, init) {
      calls.push([path, init?.body]);
      return {
        ok: true,
        data: path.endsWith("/complete")
          ? {
              outcome: "attached",
              attachmentId,
            }
          : {
              mode: "single",
              sourceId,
              sourceFileId,
              uploadUrl: "https://r2.example/u",
              expiresAt: "2026-01-01T00:00:00.000Z",
            },
      };
    },
    async put(_url, body) {
      sent.push(Buffer.from(body).toString("utf8"));
      return { etag: "" };
    },
  };
  const { completed } = await uploadFile(api, join(directory, "rip.log"), {
    attachmentAlbumId: albumId,
  });
  expect(completed).toEqual({ outcome: "attached", attachmentId });
  expect(sent).toEqual(["log"]);
  expect(calls.map(([path]) => path)).toEqual([
    "/api/uploads",
    `/api/uploads/${sourceId}/${sourceFileId}/complete`,
  ]);
  expect(calls[0]![1]).toMatchObject({
    filename: "rip.log",
    byteSize: 3,
    attachmentAlbumId: albumId,
  });
});

describe("local transcoding", () => {
  const jobId = randomUUIDv7();
  const itemId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  const owner = `local:${randomUUIDv7()}`;
  function api(calls: Array<[string, unknown]>, status = "pending"): Api {
    return {
      asProfile() {
        return this;
      },
      async json(path, init) {
        calls.push([path, init?.body]);
        if (path.endsWith(`/local-jobs/${jobId}`)) {
          return {
            ok: true,
            data: {
              items: [{ itemId, sourceFileId, status }],
            },
          };
        }
        if (path.endsWith("/claim")) {
          return {
            ok: true,
            data: {
              owner,
              fence: 2,
              leaseExpiresAt: Date.now() + 1,
              request: {
                job_id: "x",
              },
            },
          };
        }
        return {
          ok: true,
          data: {},
        };
      },
      put: () => Promise.reject(new Error("unexpected upload")),
    };
  }

  it("claims pending items, runs the transcoder on the local file and reports the lease", async () => {
    const calls: Array<[string, unknown]> = [];
    const runs: unknown[] = [];
    const count = await transcodeLocally(
      api(calls),
      jobId,
      new Map([[sourceFileId, "D:/music/disc.flac"]]),
      {
        run: async (input, request) => {
          runs.push([input, request]);
          return {
            job_id: "x",
            status: "completed",
            outputs: [],
          };
        },
      },
    );
    expect(count).toBe(1);
    expect(runs).toEqual([["D:/music/disc.flac", { job_id: "x" }]]);
    expect(calls.at(-1)).toEqual([
      `/api/uploads/local-jobs/${jobId}/items/${itemId}/result`,
      { owner, fence: 2, result: { job_id: "x", status: "completed", outputs: [] } },
    ]);
  });

  it("releases the item as failed when the transcoder fails", async () => {
    const calls: Array<[string, unknown]> = [];
    await expect(
      transcodeLocally(api(calls), jobId, new Map([[sourceFileId, "disc.flac"]]), {
        run: () => Promise.reject(new Error("ffmpeg exploded")),
      }),
    ).rejects.toThrow("ffmpeg exploded");
    expect(calls.at(-1)).toEqual([
      `/api/uploads/local-jobs/${jobId}/items/${itemId}/fail`,
      { owner, fence: 2, message: "ffmpeg exploded" },
    ]);
  });

  it("skips items that are no longer pending", async () => {
    const calls: Array<[string, unknown]> = [];
    const count = await transcodeLocally(api(calls, "succeeded"), jobId, new Map(), {
      run: () => Promise.reject(new Error("unexpected run")),
    });
    expect(count).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("runs remote-input local repair jobs with null input path and reports results", async () => {
    const calls: Array<[string, unknown]> = [];
    const runs: unknown[] = [];
    const summary = await runLocalRemoteJob(api(calls), jobId, {
      run: async (input, request) => {
        runs.push([input, request]);
        return {
          job_id: "x",
          status: "completed",
          outputs: [],
        };
      },
    });
    expect(summary).toEqual({ completed: 1, failed: 0 });
    expect(runs).toEqual([[null, { job_id: "x" }]]);
    expect(calls.at(-1)).toEqual([
      `/api/uploads/local-jobs/${jobId}/items/${itemId}/result`,
      { owner, fence: 2, result: { job_id: "x", status: "completed", outputs: [] } },
    ]);
  });
});
