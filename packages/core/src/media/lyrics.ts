import { detectTextEncoding } from "../text/text-encoding.ts";
import { multiLine } from "../text/text.ts";

/**
 * Lyrics are stored as they were written, plain or as LRC, and read here where they are shown, so
 * that an edit starts from the original. LRC has no standard; what is read is what players agree on:
 *
 * - `[mm:ss.xx]` before a line says when it starts, several of them repeat it;
 * - `[offset:ms]` moves every line, a positive one to earlier;
 * - `[ar:…]` and the like describe the file, and are not sung;
 * - times within a line (enhanced LRC) are left out.
 */

/** What starts at one time: a line, along with its translation where it has one. */
export interface LyricsLine {
  startMs: number;
  /** Empty where the singing pauses. */
  text: string;
}

export interface Lyrics {
  /** The words alone, as they read without timing. */
  text: string;
  /** The words by when they start, or null when they are not timed. */
  lines: readonly LyricsLine[] | null;
}

const TIME = String.raw`(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?`;
const LEADING_TIMES = new RegExp(String.raw`^\s*(?:\[${TIME}\]\s*)+`, "u");
const LINE_TIME = new RegExp(String.raw`\[${TIME}\]`, "gu");
const WORD_TIME = new RegExp(String.raw`\[${TIME}\]|<${TIME}>`, "gu");
const OFFSET = /^\s*\[offset:\s*([+-]?\d{1,7})\s*\]\s*$/iu;
const FILE_TAG =
  /^\s*\[(?:al|ar|au|by|encoding|hash|id|kana|la|length|lr|offset|re|sign|ti|tool|total|ve|#)\s*:.*\]\s*$/iu;

function milliseconds(minutes: string, seconds: string, fraction = ""): number {
  return (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, "0"));
}

function withoutWordTimes(text: string): string {
  const words = text.replaceAll(WORD_TIME, "");
  return (words === text ? text : words.replaceAll(/ {2,}/gu, " ")).trim();
}

export function parseLyrics(source: string): Lyrics {
  const timed: LyricsLine[] = [];
  /** The entries of the line read last, which lines without a time of their own go on. */
  let last: LyricsLine[] = [];
  let intro = "";
  let offset = 0;
  for (const line of source.split(/\r\n?|\n/u)) {
    const times = LEADING_TIMES.exec(line)?.[0];
    if (times !== undefined) {
      const text = withoutWordTimes(line.slice(times.length));
      last = Array.from(times.matchAll(LINE_TIME), ([, minutes, seconds, fraction]) => ({
        startMs: milliseconds(minutes!, seconds!, fraction),
        text,
      }));
      timed.push(...last);
      continue;
    }
    offset = Number(OFFSET.exec(line)?.[1] ?? offset);
    const text = FILE_TAG.test(line) ? "" : withoutWordTimes(line);
    if (!text) {
      continue;
    }
    if (!last.length) {
      intro = joinLines(intro, text);
    }
    for (const entry of last) {
      entry.text = joinLines(entry.text, text);
    }
  }
  if (!timed.length) {
    return {
      text: source,
      lines: null,
    };
  }

  if (intro) {
    timed.unshift({
      startMs: 0,
      text: intro,
    });
  }
  const lines: LyricsLine[] = [];
  for (const { startMs, text } of timed.toSorted((left, right) => left.startMs - right.startMs)) {
    const start = Math.max(0, startMs - offset);
    const same = lines.at(-1);
    if (same?.startMs === start) {
      same.text = joinLines(same.text, text);
    } else {
      lines.push({
        startMs: start,
        text,
      });
    }
  }
  return {
    text: lines
      .map(({ text }) => text)
      .join("\n")
      .trim(),
    // Some programs write the same time before every line of lyrics that are not timed.
    lines: lines.length > 1 ? lines : null,
  };
}

function joinLines(before: string, after: string): string {
  return before && after ? `${before}\n${after}` : before || after;
}

/**
 * The text of a lyrics file as a track keeps it. Its encoding is the likeliest one: lyrics that are
 * read wrong are easily replaced, so nobody is asked.
 */
export function decodeLyrics(bytes: ArrayBuffer | ArrayBufferView): string {
  return multiLine(detectTextEncoding(bytes, (text) => parseLyrics(text).lines !== null).text);
}

/** The index of the line that is sung at a time, or -1 before the first. */
export function lyricsLineAt(lines: readonly LyricsLine[], positionMs: number): number {
  return lines.findLastIndex(({ startMs }) => startMs <= positionMs);
}
