import { describe, expect, it, vi } from "vite-plus/test";

import { LIMITS } from "../limits.ts";
import { planImport, type ImportFile } from "./plan-import.ts";

const text = (name: string, content = "text"): ImportFile => ({
  name,
  content: new Blob([content]),
});
const cue = (name: string, reference = `${name}.wav`, title?: string) =>
  text(
    `${name}.cue`,
    `${title ? `TITLE "${title}"\n` : ""}FILE "${reference}" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n`,
  );

/** Creates a synthetic TAK file with an APEv2 Album tag. */
function tagged(name: string, album: string): ImportFile {
  const value = new TextEncoder().encode(album);
  const numbers = (...values: number[]) => new Uint8Array(new Uint32Array(values).buffer);
  const item = new Blob([numbers(value.length, 0), "Album\0", value]);
  return {
    name,
    content: new Blob(["tBaK", item, "APETAGEX", numbers(2000, item.size + 32, 1, 0, 0, 0)]),
  };
}

async function plan(files: ImportFile[], oneAlbum = false) {
  const { imports, leftOut, copies, spareCueSheets } = await planImport(files, {
    cueEncoding: () => "utf-8",
    oneAlbum,
  });
  const names = (planned: ImportFile[]) => planned.map(({ name }) => name);
  return {
    imports: imports.map(({ title, files: own }) => [title, names(own.map(({ file }) => file))]),
    leftOut: names(leftOut),
    copies: names(copies),
    ...(spareCueSheets.length > 0 ? { spareCueSheets: names(spareCueSheets) } : {}),
  };
}

const problemOf = (files: ImportFile[]) =>
  plan(files).then(
    () => null,
    (error: { problem?: unknown }) => error.problem,
  );

describe("loose audio", () => {
  it("creates one import with all companion files when tags match a single album", async () => {
    expect(
      await plan([
        tagged("1.tak", "A"),
        tagged("2.tak", "A"),
        text("rip.log"),
        text("cover.jpg"),
        text("9.lrc"),
      ]),
    ).toEqual({
      imports: [[null, ["cover.jpg", "rip.log", "9.lrc", "1.tak", "2.tak"]]],
      leftOut: [],
      copies: [],
    });
  });

  it("creates one import per album and attaches companion files matching track stems", async () => {
    const files = [
      tagged("1.tak", "A"),
      tagged("2.tak", "B"),
      tagged("3.tak", "A"),
      text("4.tak"),
      text("2.LRC"),
      text("9.lrc"),
      text("cover.jpg"),
    ];
    expect(await plan(files)).toEqual({
      imports: [
        ["A", ["1.tak", "3.tak"]],
        ["B", ["2.LRC", "2.tak"]],
        [null, ["4.tak"]],
      ],
      leftOut: ["9.lrc", "cover.jpg"],
      copies: [],
    });
    expect((await plan(files, true)).imports).toEqual([
      [null, ["cover.jpg", "2.LRC", "9.lrc", "1.tak", "2.tak", "3.tak", "4.tak"]],
    ]);
  });
});

describe("CUE sheets", () => {
  it("resolves audio references across file extensions", async () => {
    const files = [cue("disc", "disc.wav", "Disc"), text("disc.TAK"), text("disc.JXL")];
    const { imports } = await planImport(files, { cueEncoding: () => "shift_jis" });
    expect(imports).toEqual([
      {
        title: "Disc",
        files: [
          { file: files[0], kind: "cueSheet", textEncoding: "shift_jis" },
          { file: files[2], kind: "image" },
          {
            file: files[1],
            kind: "audio",
            cueReference: { cueFileIndex: 0, cueFileName: "disc.wav" },
          },
        ],
      },
    ]);
  });

  it("keeps unreferenced audio in a separate import while attaching unmatched companion files to a sole CUE sheet", async () => {
    expect(
      await plan([
        cue("Disc1"),
        text("Disc1.wav"),
        text("Disc1.log"),
        text("Disc2.wav"),
        text("Disc2.log"),
        text("cover.jpg"),
      ]),
    ).toEqual({
      imports: [
        [null, ["Disc1.cue", "cover.jpg", "Disc1.log", "Disc1.wav"]],
        [null, ["Disc2.log", "Disc2.wav"]],
      ],
      leftOut: [],
      copies: [],
    });
  });

  it("attaches only stem-matched companion files when multiple CUE sheets are present", async () => {
    expect(
      await plan([
        cue("Disc1"),
        text("Disc1.wav"),
        text("Disc1.log"),
        cue("Disc2", "CDImage.wav"),
        text("CDImage.wav"),
        text("CDImage.log"),
        text("Disc2.jpg"),
        text("cover.jpg"),
        text("cover.pdf"),
      ]),
    ).toEqual({
      imports: [
        [null, ["Disc1.cue", "Disc1.log", "Disc1.wav"]],
        [null, ["Disc2.cue", "Disc2.jpg", "CDImage.log", "CDImage.wav"]],
      ],
      leftOut: ["cover.jpg", "cover.pdf"],
      copies: [],
    });
  });

  it("skips alternate-format duplicates of CUE-referenced audio", async () => {
    expect(
      await plan([cue("disc"), text("disc.wav"), tagged("Disc.tak", "A"), text("bonus.flac")]),
    ).toEqual({
      imports: [
        [null, ["disc.cue", "disc.wav"]],
        [null, ["bonus.flac"]],
      ],
      leftOut: [],
      copies: ["Disc.tak"],
    });
  });

  it("uses the most detailed of the CUE sheets that reference the same audio", async () => {
    const plain = cue("Disc");
    const detailed = cue("Disc.tag", "Disc.wav", "Album");
    const expected = {
      imports: [["Album", ["Disc.tag.cue", "Disc.wav"]]],
      leftOut: [],
      copies: [],
      spareCueSheets: ["Disc.cue"],
    };
    expect(await plan([plain, detailed, text("Disc.wav")])).toEqual(expected);
    expect(await plan([detailed, plain, text("Disc.wav")])).toEqual(expected);
    expect(await plan([plain, detailed, text("Disc.wav"), text("Disc.flac")])).toEqual({
      ...expected,
      copies: ["Disc.flac"],
    });
  });

  it("prefers index points over metadata when CUE sheets reference the same audio", async () => {
    const titled = cue("titled", "Disc.wav", "A long album title");
    const indexed = text(
      "indexed.cue",
      'FILE "Disc.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 00 00:00:00\n    INDEX 01 00:01:00\n',
    );
    expect((await plan([titled, indexed, text("Disc.wav")])).spareCueSheets).toEqual([
      "titled.cue",
    ]);
  });

  it("prompts for encoding only for selected CUE sheets", async () => {
    const plain = cue("Disc");
    const detailed = cue("Disc.tag", "Disc.wav", "Album");
    const cueEncoding = vi.fn(() => "utf-8" as const);
    await planImport([plain, detailed, text("Disc.wav")], { cueEncoding });
    expect(cueEncoding.mock.calls).toEqual([
      ["Disc.tag.cue", expect.objectContaining({ encoding: "utf-8" })],
    ]);
  });

  it("selects again when the confirmed encoding reveals that CUE sheets share audio", async () => {
    // "汉字" in GBK, which is also valid EUC-JP.
    const name = new Uint8Array([0xba, 0xba, 0xd7, 0xd6]);
    const unclear: ImportFile = {
      name: "gbk.cue",
      content: new Blob(['FILE "', name, '.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n']),
    };
    const titled = cue("utf8", "汉字.wav", "Album");
    const { imports, spareCueSheets } = await planImport([unclear, titled, text("汉字.wav")], {
      cueEncoding: (file) => (file === "gbk.cue" ? "gbk" : "utf-8"),
    });
    expect(imports.map(({ title }) => title)).toEqual(["Album"]);
    expect(spareCueSheets).toEqual([unclear]);
  });

  it("requires a unique matching file for each CUE reference", async () => {
    expect(await problemOf([cue("disc"), text("other.wav")])).toEqual({
      type: "missingCueAudio",
      cueSheet: "disc.cue",
      reference: "disc.wav",
    });
    expect(await problemOf([cue("disc"), text("disc.flac"), text("disc.tak")])).toEqual({
      type: "ambiguousCueAudio",
      cueSheet: "disc.cue",
      reference: "disc.wav",
      candidates: ["disc.flac", "disc.tak"],
    });
  });
});

it("ignores empty companion files", async () => {
  const empty = ["1.lrc", "rip.log", "cover.jpg"].map((name) => text(name, ""));
  expect(await plan([text("1.flac"), ...empty])).toEqual({
    imports: [[null, ["1.flac"]]],
    leftOut: [],
    copies: [],
  });
});

it("rejects selections without audio and companion files over their size limit", async () => {
  expect(await problemOf([text("cover.jpg")])).toEqual({ type: "noAudio" });
  const sized = (name: string, size: number): ImportFile => {
    const content = new Blob(["x"]);
    Object.defineProperty(content, "size", { value: size });
    return { name, content };
  };
  for (const [name, limit] of [
    ["1.lrc", LIMITS.textFileBytes],
    ["booklet.pdf", LIMITS.attachmentBytes],
  ] as const) {
    expect(await problemOf([text("1.flac"), sized(name, limit)])).toBeNull();
    expect(await problemOf([text("1.flac"), sized(name, limit + 1)])).toEqual({
      type: "tooLarge",
      filename: name,
      limit,
    });
  }
});
