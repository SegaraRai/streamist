import { describe, expect, it } from "vite-plus/test";

import { decodeCueSheet, detectCueSheetEncoding, matchCueSheetDecoding } from "./cue-encoding.ts";

/** Builds an ASCII CUE sheet whose TITLE value contains the given raw bytes. */
function sheet(title: number[]): Uint8Array {
  const ascii = (text: string) => text.split("").map((character) => character.charCodeAt(0));
  return new Uint8Array([
    ...ascii('TITLE "'),
    ...title,
    ...ascii('"\nFILE "a.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n'),
  ]);
}

function utf16(text: string, littleEndian: boolean, bom: boolean): Uint8Array {
  const bytes = new Uint8Array((text.length + Number(bom)) * 2);
  const view = new DataView(bytes.buffer);
  const units = [...(bom ? [0xfeff] : []), ...text.split("").map((unit) => unit.charCodeAt(0))];
  units.forEach((unit, index) => view.setUint16(index * 2, unit, littleEndian));
  return bytes;
}

const text = 'TITLE "テスト"\nFILE "a.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n';

describe("CUE sheet encoding detection", () => {
  it("detects UTF-16 with or without a BOM", () => {
    for (const littleEndian of [true, false]) {
      const encoding = littleEndian ? "utf-16le" : "utf-16be";
      for (const bom of [true, false]) {
        expect(detectCueSheetEncoding(utf16(text, littleEndian, bom))).toMatchObject({
          encoding,
          text,
          confident: true,
        });
      }
    }
  });

  it("detects valid UTF-8 with confidence", () => {
    expect(detectCueSheetEncoding(new TextEncoder().encode(text))).toMatchObject({
      encoding: "utf-8",
      text,
      confident: true,
    });
  });

  it("distinguishes Shift_JIS kana, EUC-JP kana, and Windows-1252 Latin", () => {
    expect(detectCueSheetEncoding(sheet([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]))).toMatchObject({
      encoding: "shift_jis",
      confident: true,
    });
    // GBK decodes EUC-JP kana to the same characters, so there is only one unique reading.
    const eucJp = detectCueSheetEncoding(sheet([0xa5, 0xc6, 0xa5, 0xb9, 0xa5, 0xc8]));
    expect(eucJp).toMatchObject({ encoding: "euc-jp", confident: true });
    expect(eucJp.text).toContain("テスト");
    const latin = detectCueSheetEncoding(sheet([0x43, 0x61, 0x66, 0xe9]));
    expect(latin).toMatchObject({ encoding: "windows-1252", confident: true });
    expect(latin.text).toContain("Café");
  });

  it("marks kanji-only ambiguous bytes as low-confidence while preferring Shift_JIS", () => {
    const decoding = detectCueSheetEncoding(sheet([0x8a, 0xbf, 0x8e, 0x9a]));
    expect(decoding).toMatchObject({ encoding: "shift_jis", confident: false });
    expect(decoding.text).toContain("漢字");
    expect(decoding.readings.map(({ encoding }) => encoding)).toContain("gbk");
  });
});

describe("matching a CUE sheet's encoding to the files next to it", () => {
  // "漢字" in Shift_JIS, which reads as "娍帤" in GBK.
  const kanji = new Uint8Array([0x8a, 0xbf, 0x8e, 0x9a]);
  const named = (reference: BlobPart) =>
    new Blob([
      'TITLE "',
      kanji,
      '"\nFILE "',
      reference,
      '.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n',
    ])
      .arrayBuffer()
      .then(detectCueSheetEncoding);

  it("settles on the only reading that names an existing file", async () => {
    const decoding = await named(kanji);
    expect(decoding.confident).toBe(false);
    for (const [name, encoding] of [
      ["漢字.flac", "shift_jis"],
      ["娍帤.wav", "gbk"],
    ] as const) {
      const matched = matchCueSheetDecoding(decoding, [{ name: "other.wav" }, { name }]);
      expect(matched).toMatchObject({ encoding, confident: true });
      expect(matched.readings).toHaveLength(1);
    }
  });

  it("stays unclear when the filename reads the same in every encoding or matches no file", async () => {
    const ascii = await named("disc");
    expect(matchCueSheetDecoding(ascii, [{ name: "disc.wav" }])).toEqual(ascii);
    const missing = await named(kanji);
    expect(matchCueSheetDecoding(missing, [{ name: "other.wav" }])).toEqual(missing);
  });
});

describe("decoding a CUE sheet", () => {
  it("decodes using an explicit encoding and throws on invalid byte sequences", () => {
    const kanji = sheet([0x8a, 0xbf, 0x8e, 0x9a]);
    expect(decodeCueSheet(kanji, "gbk")).toContain("娍帤");
    expect(decodeCueSheet(kanji)).toContain("漢字");
    expect(() => decodeCueSheet(sheet([0x81, 0x20]), "shift_jis")).toThrow();
  });
});
