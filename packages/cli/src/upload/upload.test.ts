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
  it("binds CUE references across extensions and keeps artwork with a single source", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.wav"),
      "disc.flac": "audio",
      "cover.jpg": "image",
      ".hidden.png": "image",
      "notes.txt": "text",
    });
    const {
      sources: [source, ...rest],
    } = await planSources(directory);
    expect(rest).toEqual([]);
    expect(source!.label).toBe("Album");
    expect(source!.files.map(({ path, kind, cueFileIndex }) => [path, kind, cueFileIndex])).toEqual(
      [
        [join(directory, "disc.cue"), "cueSheet", undefined],
        [join(directory, "disc.flac"), "audio", 0],
        [join(directory, "cover.jpg"), "image", undefined],
        [join(directory, "notes.txt"), "supplemental", undefined],
      ],
    );
  });

  it("imports TAK and JPEG XL with matching CUE and log names", async () => {
    const directory = await folder({
      "disc.CUE": cue("disc.wav"),
      "disc.TAK": "audio",
      "disc.JXL": "image",
      "disc.log": "log",
    });
    const {
      sources: [source],
    } = await planSources(directory);
    expect(source!.files.map((file) => file.kind)).toEqual([
      "cueSheet",
      "audio",
      "image",
      "supplemental",
    ]);
    expect(source!.files[1]?.path).toBe(join(directory, "disc.TAK"));
  });

  it("separates CUE sheets and leaves artwork out when it cannot be attributed", async () => {
    const directory = await folder({
      "a.cue": cue("a.wav", "A"),
      "a.flac": "audio",
      "b.cue": cue("b.wav", "B"),
      "b.flac": "audio",
      "cover.jpg": "image",
      "a.log": "log",
    });
    const { sources, leftOut } = await planSources(directory);
    expect(sources.map(({ label, files }) => [label, files.length])).toEqual([
      ["A", 3],
      ["B", 2],
    ]);
    expect(leftOut).toEqual([join(directory, "cover.jpg")]);
  });

  it("groups loose audio by album tags unless oneAlbum is set", async () => {
    const directory = await folder({
      "1.flac": flac("ALBUM=First"),
      "2.flac": flac("ALBUM=Second"),
      "3.flac": flac("ALBUM=First"),
      "2.lrc": "[00:01.00]Two",
      "4.lrc": "[00:01.00]Four",
      "5.lrc": "",
      "cover.jpg": "image",
    });
    const { sources, leftOut } = await planSources(directory);
    expect(
      sources.map(({ label, files }) => [label, files.map(({ path }) => basename(path))]),
    ).toEqual([
      ["First", ["1.flac", "3.flac"]],
      ["Second", ["2.flac", "2.lrc"]],
    ]);
    expect(leftOut).toEqual([join(directory, "4.lrc"), join(directory, "cover.jpg")]);

    const together = await planSources(directory, { oneAlbum: true });
    expect(together.leftOut).toEqual([]);
    expect(together.sources.map(({ files }) => files.length)).toEqual([6]);
  });

  it("imports loose audio as one source and rejects a missing CUE file", async () => {
    const loose = await folder({ "1.flac": "a", "2.flac": "b" });
    expect((await planSources(loose)).sources[0]!.files.map(({ kind }) => kind)).toEqual([
      "audio",
      "audio",
    ]);
    const broken = await folder({ "disc.cue": cue("missing.wav") });
    await expect(planSources(join(broken, "disc.cue"))).rejects.toThrow("missing audio");
  });

  it("attaches all lyrics files in a single-album directory, or only the matching one for a single audio file", async () => {
    const directory = await folder({
      "1.flac": "a",
      "2.flac": "b",
      "1.LRC": "[00:01.00]One",
      "2.lrc": "",
      "3.lrc": "other",
      "1.txt": "notes",
    });
    const planned = async (path: string) =>
      (await planSources(path)).sources[0]!.files.map((file) => [file.path, file.kind]);
    expect(await planned(directory)).toEqual([
      [join(directory, "1.flac"), "audio"],
      [join(directory, "2.flac"), "audio"],
      [join(directory, "1.LRC"), "supplemental"],
      [join(directory, "1.txt"), "supplemental"],
      [join(directory, "3.lrc"), "supplemental"],
    ]);
    expect(await planned(join(directory, "2.flac"))).toEqual([
      [join(directory, "2.flac"), "audio"],
    ]);
    expect(await planned(join(directory, "1.flac"))).toHaveLength(2);
    expect((await planSources(join(directory, "1.flac"))).leftOut).toEqual([]);
  });

  it("attaches lyrics files only when importing a single-CUE directory", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.flac"),
      "disc.flac": "audio",
      "empty.lrc": "",
      "one.lrc": "[00:01.00]One",
    });
    const planned = async (path: string) => {
      const { sources, leftOut } = await planSources(path);
      expect(leftOut).toEqual([]);
      return sources.map(({ files }) => files.map((file) => basename(file.path)));
    };
    expect(await planned(directory)).toEqual([["disc.cue", "disc.flac", "one.lrc"]]);
    expect(await planned(join(directory, "disc.cue"))).toEqual([["disc.cue", "disc.flac"]]);
  });

  it("imports loose audio beside CUE sheets by album, leaving companions to a single sheet", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.wav", "Disc"),
      "disc.flac": "audio",
      "bonus 1.flac": flac("ALBUM=First"),
      "bonus 2.flac": flac("ALBUM=Second"),
      "bonus 2.lrc": "[00:01.00]Two",
      "cover.jpg": "image",
    });
    const planned = async (path: string, oneAlbum = false) => {
      const { sources, leftOut } = await planSources(path, { oneAlbum });
      return {
        sources: sources.map(({ label, files }) => [
          label,
          files.map((file) => basename(file.path)),
        ]),
        leftOut: leftOut.map((file) => basename(file)),
      };
    };
    const disc = ["disc.cue", "disc.flac", "cover.jpg"];
    expect(await planned(directory)).toEqual({
      sources: [
        ["Disc", disc],
        ["First", ["bonus 1.flac"]],
        ["Second", ["bonus 2.flac", "bonus 2.lrc"]],
      ],
      leftOut: [],
    });
    expect(await planned(directory, true)).toEqual({
      sources: [
        ["Disc", disc],
        [basename(directory), ["bonus 1.flac", "bonus 2.flac", "bonus 2.lrc"]],
      ],
      leftOut: [],
    });
    expect(await planned(join(directory, "disc.cue"), true)).toEqual({
      sources: [["Disc", ["disc.cue", "disc.flac"]]],
      leftOut: [],
    });

    await writeFile(join(directory, "other.cue"), cue("bonus 1.wav", "Other"));
    expect(await planned(directory)).toEqual({
      sources: [
        ["Disc", ["disc.cue", "disc.flac"]],
        ["Other", ["other.cue", "bonus 1.flac"]],
        [basename(directory), ["bonus 2.flac", "bonus 2.lrc"]],
      ],
      leftOut: ["cover.jpg"],
    });
  });

  it("assigns rip logs to the discs they are named after, with or without a CUE sheet", async () => {
    const files = {
      "Disc1.cue": cue("Disc1.wav", "One"),
      "Disc1.wav": "audio",
      "Disc1.log": "log",
      "Disc2.wav": "audio",
      "Disc2.log": "log",
      "notes.txt": "text",
    };
    const planned = async (directory: string) => {
      const { sources, leftOut } = await planSources(directory);
      return [...sources.map(({ files: own }) => own.map(({ path }) => path)), leftOut].map(
        (paths) => paths.map((path) => basename(path)),
      );
    };
    expect(await planned(await folder(files))).toEqual([
      ["Disc1.cue", "Disc1.wav", "Disc1.log", "notes.txt"],
      ["Disc2.wav", "Disc2.log"],
      [],
    ]);
    expect(await planned(await folder({ ...files, "Disc2.cue": cue("Disc2.wav", "Two") }))).toEqual(
      [
        ["Disc1.cue", "Disc1.wav", "Disc1.log"],
        ["Disc2.cue", "Disc2.wav", "Disc2.log"],
        ["notes.txt"],
      ],
    );
  });

  it("skips copies of CUE audio in another format", async () => {
    const directory = await folder({
      "disc.cue": cue("disc.wav"),
      "disc.wav": "audio",
      "disc.flac": flac("ALBUM=Album"),
      "cover.jpg": "image",
    });
    const { sources, leftOut, copies } = await planSources(directory);
    expect(sources.map(({ files }) => files.map(({ path }) => basename(path)))).toEqual([
      ["disc.cue", "disc.wav", "cover.jpg"],
    ]);
    expect(leftOut).toEqual([]);
    expect(copies).toEqual([join(directory, "disc.flac")]);
  });

  it("rejects oversized lyrics files before uploading", async () => {
    const directory = await folder({ "1.flac": "a", "3.lrc": "other" });
    await truncate(join(directory, "3.lrc"), LIMITS.textFileBytes + 1);
    await expect(planSources(directory)).rejects.toThrow(
      "3.lrc exceeds the 1 MiB attachment limit",
    );
  });

  it("skips empty notes and unknown files, and rejects oversized attachments", async () => {
    const directory = await folder({
      "1.flac": "a",
      "empty.log": "",
      "checksums.sfv": "x",
      "Booklet.PDF": "pdf",
    });
    const {
      sources: [source],
    } = await planSources(directory);
    expect(source!.files.map(({ path }) => path)).toEqual([
      join(directory, "1.flac"),
      join(directory, "Booklet.PDF"),
    ]);
    await truncate(join(directory, "Booklet.PDF"), LIMITS.attachmentBytes + 1);
    await expect(planSources(directory)).rejects.toThrow(
      "Booklet.PDF exceeds the 200 MiB attachment limit",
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
          ? { outcome: "attached", attachmentId }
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
          return { ok: true, data: { items: [{ itemId, sourceFileId, status }] } };
        }
        if (path.endsWith("/claim")) {
          return {
            ok: true,
            data: { owner, fence: 2, leaseExpiresAt: Date.now() + 1, request: { job_id: "x" } },
          };
        }
        return { ok: true, data: {} };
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
          return { job_id: "x", status: "completed", outputs: [] };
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
        return { job_id: "x", status: "completed", outputs: [] };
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
