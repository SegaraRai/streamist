import { detectTextEncoding } from "../text/text-encoding.ts";
import { multiLine } from "../text/text.ts";

/*
 * Lyrics are stored unmodified (plain text or LRC) and parsed at display time so edits preserve
 * the original source. Supported LRC conventions:
 *
 * - `[mm:ss.xx]` leading timestamps (multiple timestamps duplicate the line);
 * - `[offset:ms]` shifts all timestamps (positive shifts earlier);
 * - `[ar:…]` and other metadata tags are stripped;
 * - inline word timestamps (enhanced LRC) are stripped.
 */

/** Single timed lyrics entry (may contain multiple newline-joined lines sharing a timestamp). */
export interface LyricsLine {
  startMs: number;
  /** Empty string for instrumental/pause timestamps. */
  text: string;
}

export interface Lyrics {
  /** Plain lyrics text with timestamps and metadata tags removed. */
  text: string;
  /** Chronologically sorted timed lines, or null if the lyrics are untimed. */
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
  /** Most recently parsed timestamp entries, to which untimed continuation lines are appended. */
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
    // Some tools prefix every line of untimed lyrics with the same timestamp.
    lines: lines.length > 1 ? lines : null,
  };
}

function joinLines(before: string, after: string): string {
  return before && after ? `${before}\n${after}` : before || after;
}

/**
 * Decodes raw lyrics file bytes using automatic encoding detection and normalizes line breaks.
 * Picks the highest-scoring encoding without prompting, since lyrics are easy to re-upload.
 */
export function decodeLyrics(bytes: ArrayBuffer | ArrayBufferView): string {
  return multiLine(detectTextEncoding(bytes, (text) => parseLyrics(text).lines !== null).text);
}

/** Returns the index of the active line at `positionMs`, or -1 before the first timestamp. */
export function lyricsLineAt(lines: readonly LyricsLine[], positionMs: number): number {
  return lines.findLastIndex(({ startMs }) => startMs <= positionMs);
}
