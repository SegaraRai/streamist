/** Supported text encodings, ordered by tie-breaking priority. */
export const TEXT_ENCODINGS = [
  "utf-8",
  "utf-16le",
  "utf-16be",
  "shift_jis",
  "euc-jp",
  "gbk",
  "big5",
  "euc-kr",
  "windows-1252",
] as const;

type TextEncoding = (typeof TEXT_ENCODINGS)[number];

export interface TextReading {
  encoding: TextEncoding;
  text: string;
}

export interface TextDecoding extends TextReading {
  /** False when another encoding produces a comparably high-scoring decoding. */
  confident: boolean;
  /** Distinct candidate decodings across supported encodings, ordered best first. */
  readings: TextReading[];
}

/** Legacy encodings attempted when input is neither BOM-marked UTF-16 nor valid UTF-8. */
const LEGACY_ENCODINGS = [
  "shift_jis",
  "euc-jp",
  "gbk",
  "big5",
  "euc-kr",
  "windows-1252",
] as const satisfies readonly TextEncoding[];

/** Minimum per-character score margin over the runner-up required for `confident: true`. */
const CONFIDENT_MARGIN = 0.5;

export function byteView(bytes: ArrayBuffer | ArrayBufferView): Uint8Array {
  return bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function decode(view: Uint8Array, encoding: TextEncoding): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(view);
  } catch {
    return null;
  }
}

/** Detects BOM-less UTF-16 endianness by checking for alternating zero bytes from ASCII characters. */
function unmarkedUtf16(view: Uint8Array): "utf-16le" | "utf-16be" | null {
  const length = Math.min(view.length, 4096) & ~1;
  if (length < 8) {
    return null;
  }
  let evenZeros = 0;
  let oddZeros = 0;
  for (let index = 0; index < length; index += 2) {
    evenZeros += Number(view[index] === 0);
    oddZeros += Number(view[index + 1] === 0);
  }
  const pairs = length / 2;
  if (oddZeros > pairs * 0.4 && evenZeros < pairs * 0.1) {
    return "utf-16le";
  }
  if (evenZeros > pairs * 0.4 && oddZeros < pairs * 0.1) {
    return "utf-16be";
  }
  return null;
}

/**
 * Heuristic character plausibility score for titles and filenames: rewards kana, hangul, CJK
 * ideographs, and accented Latin; penalizes control chars, private-use code points, and halfwidth katakana.
 */
function characterScore(code: number): number {
  if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
    return -3;
  }
  if (code >= 0x80 && code <= 0x9f) {
    return -3;
  }
  if (code >= 0xa0 && code <= 0xff) {
    // Accented Latin letters and common punctuation.
    return (code >= 0xc0 && code !== 0xd7 && code !== 0xf7) || code === 0xa0 ? 1 : 0;
  }
  if (code >= 0x2000 && code <= 0x206f) {
    // General punctuation: dashes, quotes, ellipses.
    return 1;
  }
  if (code >= 0x3000 && code <= 0x303f) {
    // CJK punctuation.
    return 1;
  }
  if (code >= 0x3040 && code <= 0x30ff) {
    // Hiragana and katakana.
    return 2;
  }
  if (code >= 0x4e00 && code <= 0x9fff) {
    return 1;
  }
  if (code >= 0xac00 && code <= 0xd7a3) {
    // Hangul syllables.
    return 1;
  }
  if (code >= 0xff01 && code <= 0xff5e) {
    // Fullwidth ASCII.
    return 1;
  }
  if (code >= 0xff61 && code <= 0xff9f) {
    // Halfwidth katakana.
    return -1;
  }
  if ((code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd) {
    return -3;
  }
  return -1;
}

/** Mean plausibility score across non-ASCII and control characters (0 for plain ASCII). */
function textScore(text: string): number {
  let total = 0;
  let count = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (code >= 0x80 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      total += characterScore(code);
      count += 1;
    }
  }
  return count ? total / count : 0;
}

/**
 * Detects the encoding of raw bytes. Checks UTF-16 BOM, BOM-less UTF-16, and strict UTF-8 first;
 * otherwise scores each decodable legacy encoding and sets `confident: true` only if the top score
 * beats the runner-up by `CONFIDENT_MARGIN`.
 */
export function detectTextEncoding(
  bytes: ArrayBuffer | ArrayBufferView,
  /** Format validator used to prefer encodings that produce valid file syntax. */
  parses: (text: string) => boolean,
): TextDecoding {
  const view = byteView(bytes);
  const settled = (encoding: TextEncoding, text: string): TextDecoding => ({
    encoding,
    text,
    confident: true,
    readings: [{ encoding, text }],
  });
  if (view[0] === 0xff && view[1] === 0xfe) {
    return settled("utf-16le", new TextDecoder("utf-16le").decode(view));
  }
  if (view[0] === 0xfe && view[1] === 0xff) {
    return settled("utf-16be", new TextDecoder("utf-16be").decode(view));
  }
  const utf16 = unmarkedUtf16(view);
  const utf16Text = utf16 ? decode(view, utf16) : null;
  if (utf16 && utf16Text !== null && parses(utf16Text)) {
    return settled(utf16, utf16Text);
  }
  const utf8 = decode(view, "utf-8");
  if (utf8 !== null) {
    return settled("utf-8", utf8);
  }
  const scored = LEGACY_ENCODINGS.flatMap((encoding) => {
    const text = decode(view, encoding);
    return text === null ? [] : [{ encoding, text, parses: parses(text), score: textScore(text) }];
  });
  const parsing = scored.filter((reading) => reading.parses);
  const ranked = (parsing.length ? parsing : scored).toSorted(
    (left, right) =>
      right.score - left.score ||
      TEXT_ENCODINGS.indexOf(left.encoding) - TEXT_ENCODINGS.indexOf(right.encoding),
  );
  // Deduplicate encodings that produce identical decoded text, keeping the highest-priority name.
  const distinct = ranked.filter(
    (reading, index) => ranked.findIndex(({ text }) => text === reading.text) === index,
  );
  const [best, second] = distinct;
  if (!best) {
    // Fallback for type safety: windows-1252 decodes any byte sequence.
    return settled("windows-1252", new TextDecoder("windows-1252").decode(view));
  }
  return {
    encoding: best.encoding,
    text: best.text,
    confident: !second || best.score - second.score >= CONFIDENT_MARGIN,
    readings: distinct.map(({ encoding, text }) => ({
      encoding,
      text,
    })),
  };
}
