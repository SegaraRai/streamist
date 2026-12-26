import { LIMITS } from "@streamist/core/limits";
import { expect, it, vi } from "vite-plus/test";

import { pairLyrics, readLyrics } from "./lyrics.ts";

const file = (filename: string, text = "") => ({
  filename,
  kind: /\.flac$/iu.test(filename) ? ("audio" as const) : ("supplemental" as const),
  objectKey: filename,
  byteSize: new TextEncoder().encode(text).byteLength,
  text,
});

const pairs = (...names: string[]) =>
  [...pairLyrics(names.map((name) => file(name)))].map(([audio, lyrics]) => [
    audio.filename,
    lyrics.filename,
  ]);

it("pairs lyrics with the audio of their name, whatever its case or form", () => {
  expect(pairs("01 が.flac", "02.flac", "03.flac", "01 が.LRC", "02.lrc", "04.lrc")).toEqual([
    ["01 が.flac", "01 が.LRC"],
    ["02.flac", "02.lrc"],
  ]);
});

it("leaves out names that several files share, and other notes", () => {
  expect(pairs("a.flac", "A.FLAC", "a.lrc")).toEqual([]);
  expect(pairs("a.flac", "a.lrc", "A.LRC")).toEqual([]);
  expect(pairs("a.flac", "a.txt")).toEqual([]);
});

it("reads the lyrics of an import, and goes on without those it cannot use", async () => {
  const line = "[00:01.00]One";
  // Line breaks take two bytes in JSON, so that these are too long only as they are sent.
  const long = "a\n".repeat(LIMITS.importedLyricsBytes / 2 - 10);
  const huge = "a".repeat(LIMITS.importedLyricsBytes * 2 + 1);
  const files = [
    ...["1", "2", "3", "4", "5"].map((name) => file(`${name}.flac`)),
    file("1.lrc", `\uFEFF${line}\r\n`),
    file("2.lrc", long),
    file("3.lrc", huge),
    file("4.lrc", " \n"),
    file("5.lrc", "gone"),
  ];
  const get = vi.fn(async (key: string) => {
    const text = files.find(({ objectKey }) => objectKey === key)!.text;
    return text === "gone"
      ? null
      : { arrayBuffer: async () => new TextEncoder().encode(text).buffer };
  });
  const { lyrics, skipped } = await readLyrics({ get } as unknown as R2Bucket, files);
  expect([...lyrics].map(([{ filename }, text]) => [filename, text])).toEqual([["1.flac", line]]);
  expect(skipped.map(({ filename }) => filename).toSorted()).toEqual(["2.lrc", "3.lrc", "5.lrc"]);
  expect(get).not.toHaveBeenCalledWith("3.lrc");
});
