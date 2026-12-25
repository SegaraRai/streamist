/** Encodings that text files come in, in the order a tie is settled. */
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

export type TextEncoding = (typeof TEXT_ENCODINGS)[number];

export interface TextReading {
  encoding: TextEncoding;
  text: string;
}

export interface TextDecoding extends TextReading {
  /** False when another encoding reads the file nearly as well. */
  confident: boolean;
  /** Every distinct text an encoding reads the file as, best first. */
  readings: TextReading[];
}

/** The legacy encodings tried when a file is neither Unicode with a BOM nor valid UTF-8. */
const LEGACY_ENCODINGS = [
  "shift_jis",
  "euc-jp",
  "gbk",
  "big5",
  "euc-kr",
  "windows-1252",
] as const satisfies readonly TextEncoding[];

/** How much better per non-ASCII character the best reading must be to need no question. */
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

/** The byte order of UTF-16 without a BOM: ASCII commands leave every other byte zero. */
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
 * How natural a character is in a title or a filename. Kana, hangul, ideographs and Latin
 * letters are what they hold; controls, private use and halfwidth katakana are what a wrong
 * encoding makes of them.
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

/** The mean score of the characters outside ASCII; a text without any scores 0. */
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
 * Reads a text file whose encoding is not known. A BOM, unmarked UTF-16 and valid UTF-8 settle it;
 * otherwise each legacy encoding that reads the file is scored by how natural its text is, and
 * the reading is confident only when no other comes close.
 */
export function detectTextEncoding(
  bytes: ArrayBuffer | ArrayBufferView,
  /** Whether a text is of the format that the file should have, which a wrong reading may break. */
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
  // Encodings that agree on the text are one reading, named by the encoding preferred.
  const distinct = ranked.filter(
    (reading, index) => ranked.findIndex(({ text }) => text === reading.text) === index,
  );
  const [best, second] = distinct;
  if (!best) {
    // windows-1252 reads any byte, so a file always has a reading; this keeps the type honest.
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
