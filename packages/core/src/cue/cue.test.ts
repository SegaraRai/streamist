import { describe, expect, it } from "vite-plus/test";

import { decodeCueSheet } from "./cue-encoding.ts";
import {
  CueSheetParseError,
  CueSheetValidationError,
  cueFileForBinding,
  cueFramesToMilliseconds,
  parseCueSheet,
  planCueFileTrackRanges,
  validateCueSheet,
} from "./cue.ts";

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error("expected test fixture value");
  }
  return value;
}

describe("CUE parsing", () => {
  it("decodes UTF-16 and Shift_JIS source files", () => {
    const utf16 = new Uint8Array([
      0xff, 0xfe, 0x54, 0x00, 0x49, 0x00, 0x54, 0x00, 0x4c, 0x00, 0x45, 0x00,
    ]);
    expect(decodeCueSheet(utf16)).toBe("TITLE");
    const shiftJis = new Uint8Array([
      0x54, 0x49, 0x54, 0x4c, 0x45, 0x20, 0x22, 0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x22,
    ]);
    expect(decodeCueSheet(shiftJis)).toBe('TITLE "テスト"');
  });

  it("parses a BOM, quoted Unicode metadata, REM and a quoted filename", () => {
    const cue = parseCueSheet(`\uFEFFREM GENRE "ゲーム音楽"
PERFORMER "菅野 よう子"
TITLE "攻殻機動隊"
FILE "Disc 1 音源.flac" WAVE
  TRACK 01 AUDIO
    TITLE "inner universe"
    PERFORMER "Origa"
    REM COMPOSER "菅野 よう子"
    INDEX 01 00:00:00`);

    expect(cue.title).toBe("攻殻機動隊");
    expect(cue.rems).toContainEqual({ key: "GENRE", value: "ゲーム音楽" });
    const file = required(cue.files[0]);
    expect(file.filename).toBe("Disc 1 音源.flac");
    expect(required(file.tracks[0])).toMatchObject({
      number: 1,
      title: "inner universe",
      performer: "Origa",
      rems: [{ key: "COMPOSER", value: "菅野 よう子" }],
    });
  });

  it("preserves multiple TRACKs, INDEX 00/01, PREGAP and POSTGAP", () => {
    const cue = parseCueSheet(`FILE "album.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00
  POSTGAP 00:00:15
TRACK 02 AUDIO
  PREGAP 00:02:00
  INDEX 01 04:10:20
TRACK 03 AUDIO
  INDEX 00 08:20:00
  INDEX 01 08:22:00`);

    const tracks = required(cue.files[0]).tracks;
    expect(tracks).toHaveLength(3);
    expect(required(tracks[1]).pregapFrames).toBe(150);
    expect(required(tracks[2]).indexes).toEqual([
      { number: 0, frames: 37_500 },
      { number: 1, frames: 37_650 },
    ]);
    expect(() => validateCueSheet(cue)).not.toThrow();
  });

  it("supports multiple FILE sections and resets offsets per file", () => {
    const cue = parseCueSheet(`FILE "disc-1.flac" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00
FILE "disc-2.mp3" MP3
TRACK 02 AUDIO
  INDEX 01 00:00:00`);

    expect(cue.files.map(({ filename, type }) => ({ filename, type }))).toEqual([
      { filename: "disc-1.flac", type: "WAVE" },
      { filename: "disc-2.mp3", type: "MP3" },
    ]);
    expect(() => validateCueSheet(cue)).not.toThrow();
    expect(() => validateCueSheet(cue, { allowMultipleFiles: false })).toThrow(
      CueSheetValidationError,
    );
  });

  it("reports the source line for malformed commands", () => {
    expect(() => parseCueSheet("FILE album.wav WAVE\nINDEX 01 00:00:00")).toThrow(
      new CueSheetParseError("INDEX requires a preceding TRACK", 2),
    );
  });

  it("skips commands outside the standard and commands without a value", () => {
    const cue = parseCueSheet(
      [
        "; made by hand",
        'TITLE "Album"',
        'FILE "album.flac" FLAC',
        "  TRACK 01 AUDIO",
        '    COMPOSER "Somebody"',
        "    PERFORMER",
        "    INDEX 01 00:00:00",
      ].join("\r"),
    );
    expect(() => validateCueSheet(cue)).not.toThrow();
    expect(cue).toMatchObject({ title: "Album", files: [{ type: "FLAC" }] });
    expect(required(required(cue.files[0]).tracks[0]).performer).toBeNull();
  });

  it("truncates metadata fields exceeding library length limits", () => {
    const long = "🎵".repeat(600);
    const sheet = parseCueSheet(`TITLE "${long}"
REM GENRE "${long}"
FILE "disc.wav" WAVE
TRACK 01 AUDIO
  TITLE "${long}"
  PERFORMER "${long}"
  ISRC ${"A".repeat(200)}
  FLAGS DCP ${"X".repeat(100)}
  INDEX 01 00:00:00`);
    const track = sheet.files[0]!.tracks[0]!;
    expect(sheet.title).toBe("🎵".repeat(512));
    expect(sheet.rems[0]!.value).toBe("🎵".repeat(256));
    expect(track).toMatchObject({
      title: sheet.title,
      performer: sheet.title,
      isrc: "A".repeat(128),
      flags: ["DCP", "X".repeat(64)],
    });
  });

  it("treats an empty quoted PERFORMER, SONGWRITER or TITLE as missing", () => {
    const cue = parseCueSheet(
      [
        'PERFORMER "Album Artist"',
        'FILE "album.wav" WAVE',
        "  TRACK 01 AUDIO",
        '    TITLE ""',
        '    PERFORMER ""',
        '    SONGWRITER "  "',
        "    INDEX 01 00:00:00",
      ].join("\r\n"),
    );
    expect(required(required(cue.files[0]).tracks[0])).toMatchObject({
      title: null,
      performer: null,
      songwriter: null,
    });
    expect(cue.performer).toBe("Album Artist");
  });

  it("moves a track declared with INDEX 00 in the previous file to the file containing its INDEX 01", () => {
    const cue = parseCueSheet(`FILE "1.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00
TRACK 02 AUDIO
  TITLE "Two"
  INDEX 00 03:00:00
FILE "2.wav" WAVE
  INDEX 01 00:00:00
TRACK 03 AUDIO
  INDEX 00 04:00:00
FILE "3.wav" WAVE
  INDEX 01 00:00:00`);
    expect(() => validateCueSheet(cue)).not.toThrow();
    expect(
      cue.files.map((file) =>
        planCueFileTrackRanges(file).map(({ track, startFrame, endFrame }) => [
          track.number,
          track.title,
          startFrame,
          endFrame,
        ]),
      ),
    ).toEqual([[[1, null, 0, null]], [[2, "Two", 0, null]], [[3, null, 0, null]]]);
  });
});

describe("CUE validation", () => {
  it("uses the supplier-provided FILE binding without inspecting the uploaded filename", () => {
    const cue = parseCueSheet(`FILE "SIRI-0003.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00`);
    expect(cueFileForBinding(cue, { cueFileIndex: 0, cueFileName: "SIRI-0003.wav" })).toBe(
      cue.files[0],
    );
  });

  it("rejects stale or out-of-range supplier bindings", () => {
    const cue = parseCueSheet(`FILE "album.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00`);
    expect(() => cueFileForBinding(cue, { cueFileIndex: 1, cueFileName: "album.wav" })).toThrow(
      CueSheetValidationError,
    );
    expect(() => cueFileForBinding(cue, { cueFileIndex: 0, cueFileName: "other.wav" })).toThrow(
      CueSheetValidationError,
    );
  });

  it("requires INDEX 01 for every track", () => {
    const cue = parseCueSheet(`FILE "album.wav" WAVE
TRACK 01 AUDIO
  INDEX 00 00:00:00`);
    expect(() => validateCueSheet(cue)).toThrow("TRACK 1 has no INDEX 01");
  });

  it("rejects timestamps outside the CD frame range", () => {
    expect(() =>
      parseCueSheet(`FILE "album.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:59:75`),
    ).toThrow("invalid INDEX timestamp at line 3");
  });

  it("rejects a duplicate INDEX with its source line", () => {
    expect(() =>
      parseCueSheet(`FILE "album.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 00:00:00
  INDEX 01 01:00:00`),
    ).toThrow("duplicate INDEX 01 at line 4");
  });

  it("converts CD frames to rounded milliseconds", () => {
    expect(cueFramesToMilliseconds(75)).toBe(1000);
    expect(cueFramesToMilliseconds(1)).toBe(13);
  });

  it("caps generated silence at the transcoder limit", () => {
    const cue = parseCueSheet(`FILE "disc.wav" WAVE
TRACK 01 AUDIO
  PREGAP 00:50:00
  INDEX 01 00:00:00
  POSTGAP 99:00:00`);
    expect(planCueFileTrackRanges(cue.files[0]!)).toMatchObject([
      { prependSilenceFrames: 50 * 75, appendSilenceFrames: 10 * 75 },
    ]);
    expect(() =>
      parseCueSheet(`FILE "disc.wav" WAVE
TRACK 01 AUDIO
  INDEX 01 999999999999999:00:00`),
    ).toThrow("invalid INDEX timestamp at line 3");
  });

  it("keeps frame precision and assigns generated gaps to appendToPrevious", () => {
    const cue = parseCueSheet(`FILE "disc-1.wav" WAVE
TRACK 01 AUDIO
  PREGAP 00:00:10
  INDEX 01 00:00:01
  POSTGAP 00:00:05
TRACK 02 AUDIO
  PREGAP 00:00:20
  INDEX 00 00:59:70
  INDEX 01 01:00:00
FILE "disc-2.wav" WAVE
TRACK 03 AUDIO
  INDEX 01 00:00:02`);
    validateCueSheet(cue);
    expect(planCueFileTrackRanges(cue.files[0]!)).toMatchObject([
      {
        startFrame: 0,
        endFrame: 4_500,
        prependSilenceFrames: 10,
        appendSilenceFrames: 25,
      },
      {
        startFrame: 4_500,
        endFrame: null,
        prependSilenceFrames: 0,
        appendSilenceFrames: 0,
      },
    ]);
    expect(planCueFileTrackRanges(cue.files[1]!)[0]).toMatchObject({
      startFrame: 0,
      endFrame: null,
    });
  });
});
