import { describe, expect, it } from "vite-plus/test";

import { decodeLyrics, lyricsLineAt, parseLyrics } from "./lyrics.ts";

/** The lines as `[start, text]`. */
const timed = (source: string) =>
  parseLyrics(source).lines?.map(({ startMs, text }) => [startMs, text]);

describe("parseLyrics", () => {
  it("leaves plain lyrics as they are, brackets included", () => {
    const text = "[Chorus: Both]\nHold the signal\n\n[ar] 3:15 <3";
    expect(parseLyrics(text)).toEqual({
      text,
      lines: null,
    });
  });

  it("parses line timestamps and strips LRC metadata tags", () => {
    const source =
      "[ti:Signal]\n[ar: Someone]\n[length: 03:20]\n\n[00:01.50]One\r\n[01:02.345] Two\n[2:03]Three";
    expect(timed(source)).toEqual([
      [1500, "One"],
      [62_345, "Two"],
      [123_000, "Three"],
    ]);
    expect(parseLyrics(source).text).toBe("One\nTwo\nThree");
  });

  it("parses 1- to 3-digit fractional seconds with dot or colon separators", () => {
    expect(timed("[00:01.5]a\n[00:02.05]b\n[00:03.005]c\n[00:04:50]d")).toEqual([
      [1500, "a"],
      [2050, "b"],
      [3005, "c"],
      [4500, "d"],
    ]);
  });

  it("expands multi-timestamp lines and sorts all lines chronologically", () => {
    expect(timed("[00:10.00][00:30.00]Chorus\n[00:20.00]Verse")).toEqual([
      [10_000, "Chorus"],
      [20_000, "Verse"],
      [30_000, "Chorus"],
    ]);
  });

  it("merges lines sharing the same timestamp regardless of file order", () => {
    expect(timed("[00:01.00]空\n[00:02.00]海\n[00:01.00]Sky\n[00:02.00]Sea")).toEqual([
      [1000, "空\nSky"],
      [2000, "海\nSea"],
    ]);
  });

  it("appends untimed continuation lines to the preceding timestamp and preserves empty pause lines", () => {
    expect(timed("Intro\n[00:01.00][00:09.00]One\nmore\n\n[00:05.00]\n[00:07.00]Two")).toEqual([
      [0, "Intro"],
      [1000, "One\nmore"],
      [5000, ""],
      [7000, "Two"],
      [9000, "One\nmore"],
    ]);
  });

  it("applies the [offset:ms] tag to all lines regardless of its position in the file", () => {
    expect(timed("[00:00.20]One\n[00:02.00]Two\n[offset:+500]")).toEqual([
      [0, "One"],
      [1500, "Two"],
    ]);
    expect(timed("[offset:-500]\n[00:01.00]One\n[00:02.00]Two")).toEqual([
      [1500, "One"],
      [2500, "Two"],
    ]);
  });

  it("strips inline enhanced-LRC word timestamps", () => {
    expect(
      timed(
        "[00:01.00]<00:01.00> Hold <00:01.40> the <00:01.80> line\n[00:02.00]ゆめ[00:02.50]を[00:03.00]",
      ),
    ).toEqual([
      [1000, "Hold the line"],
      [2000, "ゆめを"],
    ]);
  });

  it("treats lyrics where every line shares a single timestamp as untimed", () => {
    expect(parseLyrics("[00:00.00]One\n[00:00.00]Two")).toEqual({ text: "One\nTwo", lines: null });
  });
});

describe("decodeLyrics", () => {
  it("reads Shift_JIS, UTF-16 without a BOM, and UTF-8 with one", () => {
    const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));
    // "テスト" and "漢字"
    const shiftJis = [
      ...ascii("[00:01.00]"),
      0x83,
      0x65,
      0x83,
      0x58,
      0x83,
      0x67,
      ...ascii("\r\n[00:02.00]"),
      0x8a,
      0xbf,
      0x8e,
      0x9a,
    ];
    expect(decodeLyrics(new Uint8Array(shiftJis))).toBe("[00:01.00]テスト\n[00:02.00]漢字");
    const text = "[00:01.00]One\n[00:02.00]Two";
    const utf16 = Uint8Array.from(ascii(text).flatMap((code) => [code, 0]));
    expect(decodeLyrics(utf16)).toBe(text);
    expect(decodeLyrics(new TextEncoder().encode(`\uFEFF${text}\n`))).toBe(text);
  });
});

it("returns the active line index for a given playback position", () => {
  const lines = parseLyrics("[00:01.00]One\n[00:02.00]Two").lines!;
  expect([0, 1000, 1999, 2000, 90_000].map((ms) => lyricsLineAt(lines, ms))).toEqual([
    -1, 0, 0, 1, 1,
  ]);
});
