import { describe, expect, it } from "vite-plus/test";

import { planSelection } from "./plan-selection.ts";

/** Creates a synthetic TAK file with an APEv2 Album tag. */
function audio(name: string, album?: string) {
  if (!album) {
    return new File(["audio"], name);
  }
  const text = new TextEncoder().encode(album);
  const numbers = (...values: number[]) => new Uint8Array(new Uint32Array(values).buffer);
  const item = new Blob([numbers(text.length, 0), "Album\0", text]);
  return new File(["tBaK", item, "APETAGEX", numbers(2000, item.size + 32, 1, 0, 0, 0)], name);
}
const cue = (name: string) =>
  new File([`FILE "${name}.tak" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n`], `${name}.cue`);
const text = (name: string) => new File(["text"], name);

async function plan(...files: File[]) {
  const { imports, leftOut } = await planSelection(files, () => Promise.resolve("utf-8"));
  expect(new Set(imports.map(({ sourceId }) => sourceId)).size).toBe(imports.length);
  return {
    imports: imports.map((planned) => planned.files.map(({ file }) => file.name)),
    leftOut: leftOut.map(({ name }) => name),
  };
}

describe("planning a selection", () => {
  it("groups files from a single album together with companions before audio", async () => {
    expect(
      await plan(audio("1.tak", "A"), audio("2.tak", "A"), text("rip.log"), text("cover.jpg")),
    ).toEqual({ imports: [["cover.jpg", "rip.log", "1.tak", "2.tak"]], leftOut: [] });
  });

  it("splits multiple albums with matching lyrics and excludes ambiguous companions", async () => {
    expect(
      await plan(
        audio("1.tak", "A"),
        audio("2.tak", "B"),
        audio("3.tak", "A"),
        audio("4.tak"),
        text("2.lrc"),
        text("9.lrc"),
        text("cover.jpg"),
      ),
    ).toEqual({
      imports: [["1.tak", "3.tak"], ["2.lrc", "2.tak"], ["4.tak"]],
      leftOut: ["9.lrc", "cover.jpg"],
    });
  });

  it("attaches companions to a single CUE sheet and matches lyrics to loose audio by filename", async () => {
    expect(
      await plan(
        cue("disc"),
        audio("disc.tak", "A"),
        audio("bonus.tak", "A"),
        text("bonus.lrc"),
        text("cover.jpg"),
      ),
    ).toEqual({
      imports: [
        ["disc.cue", "cover.jpg", "disc.tak"],
        ["bonus.lrc", "bonus.tak"],
      ],
      leftOut: [],
    });
  });

  it("excludes ambiguous companions when multiple CUE sheets are selected", async () => {
    expect(
      await plan(cue("a"), audio("a.tak"), cue("b"), audio("b.tak"), text("cover.jpg")),
    ).toEqual({
      imports: [
        ["a.cue", "a.tak"],
        ["b.cue", "b.tak"],
      ],
      leftOut: ["cover.jpg"],
    });
  });

  it("assigns rip logs to the discs they are named after, with or without a CUE sheet", async () => {
    const files = ["Disc1.log", "Disc2.log", "notes.txt"].map(text);
    expect(await plan(cue("Disc1"), audio("Disc1.tak"), audio("Disc2.tak"), ...files)).toEqual({
      imports: [
        ["Disc1.cue", "Disc1.log", "notes.txt", "Disc1.tak"],
        ["Disc2.log", "Disc2.tak"],
      ],
      leftOut: [],
    });
    expect(
      await plan(cue("Disc1"), audio("Disc1.tak"), cue("Disc2"), audio("Disc2.tak"), ...files),
    ).toEqual({
      imports: [
        ["Disc1.cue", "Disc1.log", "Disc1.tak"],
        ["Disc2.cue", "Disc2.log", "Disc2.tak"],
      ],
      leftOut: ["notes.txt"],
    });
  });

  it("skips copies of CUE audio in another format", async () => {
    const { imports, copies } = await planSelection(
      [cue("disc"), audio("disc.tak", "A"), audio("disc.flac"), text("cover.jpg")],
      () => Promise.resolve("utf-8"),
    );
    expect(imports.map(({ files }) => files.map(({ file }) => file.name))).toEqual([
      ["disc.cue", "cover.jpg", "disc.tak"],
    ]);
    expect(copies.map(({ name }) => name)).toEqual(["disc.flac"]);
  });

  it("rejects a selection without audio", async () => {
    await expect(plan(text("cover.jpg"))).rejects.toThrow();
  });
});
