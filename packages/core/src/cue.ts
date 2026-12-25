import { clipText } from "./primitives.ts";

/** CD audio frames per second: every CUE sheet position and frame range counts in these. */
export const CUE_FRAMES_PER_SECOND = 75;

/**
 * The most silence the transcoder adds to a track. A longer PREGAP or POSTGAP is a mistake, and
 * only this much of it is added.
 */
const MAX_SILENCE_FRAMES = 60 * CUE_FRAMES_PER_SECOND;

/** The longest texts a library keeps; a sheet may write any length. */
const ISRC_MAX_LENGTH = 128;
const FLAG_MAX_LENGTH = 64;
const GENRE_MAX_LENGTH = 256;
const REMARK_MAX_LENGTH = 20_000;

export interface CueRem {
  key: string;
  value: string;
}

export interface CueIndex {
  number: number;
  frames: number;
}

export interface CueTrack {
  number: number;
  type: string;
  flags: string[];
  isrc: string | null;
  performer: string | null;
  songwriter: string | null;
  title: string | null;
  pregapFrames: number | null;
  postgapFrames: number | null;
  indexes: CueIndex[];
  rems: CueRem[];
}

export interface CueFile {
  filename: string;
  type: string;
  tracks: CueTrack[];
}

export interface CueSheet {
  catalog: string | null;
  cdTextFile: string | null;
  performer: string | null;
  songwriter: string | null;
  title: string | null;
  files: CueFile[];
  rems: CueRem[];
}

export class CueSheetParseError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(`${message} at line ${line}`);

    this.line = line;
    this.name = "CueSheetParseError";
  }
}

export class CueSheetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CueSheetValidationError";
  }
}

export interface CueFileBindingSelector {
  cueFileIndex: number;
  cueFileName: string;
}

export function cueFileForBinding(sheet: CueSheet, binding: CueFileBindingSelector): CueFile {
  const file = sheet.files[binding.cueFileIndex];
  if (!file) {
    throw new CueSheetValidationError(
      `CUE FILE index ${String(binding.cueFileIndex)} does not exist`,
    );
  }
  if (file.filename.normalize("NFC") !== binding.cueFileName.normalize("NFC")) {
    throw new CueSheetValidationError(
      `CUE FILE binding changed from "${binding.cueFileName}" to "${file.filename}"`,
    );
  }
  return file;
}

function value(argument: string | undefined, command: string, line: number): string {
  if (!argument) {
    throw new CueSheetParseError(`${command} requires an argument`, line);
  }
  if (!argument.startsWith('"')) {
    return argument;
  }
  if (!argument.endsWith('"') || argument.length < 2) {
    throw new CueSheetParseError(`unterminated quoted value for ${command}`, line);
  }
  return argument.slice(1, -1).replaceAll(/\\(.)/gu, "$1");
}

function parseFrames(argument: string | undefined, command: string, line: number): number {
  const match = argument?.match(/^(\d+):(\d{2}):(\d{2})$/u);
  if (!match) {
    throw new CueSheetParseError(`${command} requires MM:SS:FF`, line);
  }
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const frames = Number(match[3]);
  const total = (minutes * 60 + seconds) * CUE_FRAMES_PER_SECOND + frames;
  if (!Number.isSafeInteger(total) || seconds >= 60 || frames >= CUE_FRAMES_PER_SECOND) {
    throw new CueSheetParseError(`invalid ${command} timestamp`, line);
  }
  return total;
}

function parseRem(argument: string | undefined, line: number): CueRem {
  const match = argument?.match(/^(\S+)(?:\s+(.+))?$/u);
  if (!match) {
    throw new CueSheetParseError("REM requires a key", line);
  }
  const key = match[1];
  if (!key) {
    throw new CueSheetParseError("REM requires a key", line);
  }
  const name = key.toUpperCase();
  return {
    key: name,
    value:
      match[2] === undefined
        ? ""
        : clipText(
            value(match[2], "REM", line),
            name === "GENRE" ? GENRE_MAX_LENGTH : REMARK_MAX_LENGTH,
          ),
  };
}

/**
 * Reads a CUE sheet. Commands outside the standard, such as COMPOSER or a comment, are skipped:
 * rippers and players add their own, and none of them says where a track is. Texts longer than a
 * library keeps are cut, so that no name keeps the audio from being imported.
 */
export function parseCueSheet(input: string): CueSheet {
  const sheet: CueSheet = {
    catalog: null,
    cdTextFile: null,
    performer: null,
    songwriter: null,
    title: null,
    files: [],
    rems: [],
  };
  let currentFile: CueFile | null = null;
  let currentTrack: CueTrack | null = null;
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;

  for (const [index, originalLine] of text.split(/\r\n|\r|\n/u).entries()) {
    const lineNumber = index + 1;
    const line = originalLine.trim();
    if (!line) {
      continue;
    }
    const match = line.match(/^(\S+)(?:\s+(.+))?$/u);
    if (!match) {
      throw new CueSheetParseError("unable to parse command", lineNumber);
    }
    const commandToken = match[1];
    if (!commandToken) {
      throw new CueSheetParseError("unable to parse command", lineNumber);
    }
    const command = commandToken.toUpperCase();
    const argument = match[2];

    switch (command) {
      case "CATALOG":
        sheet.catalog = value(argument, command, lineNumber);
        break;
      case "CDTEXTFILE":
        sheet.cdTextFile = value(argument, command, lineNumber);
        break;
      case "FILE": {
        const fileMatch = argument?.match(/^("(?:\\.|[^"])+"|\S+)\s+(\S+)$/u);
        if (!fileMatch) {
          throw new CueSheetParseError("invalid FILE arguments", lineNumber);
        }
        currentFile = {
          filename: value(fileMatch[1], command, lineNumber),
          type: value(fileMatch[2], command, lineNumber).toUpperCase(),
          tracks: [],
        };
        sheet.files.push(currentFile);
        currentTrack = null;
        break;
      }
      case "TRACK": {
        if (!currentFile) {
          throw new CueSheetParseError("TRACK requires a preceding FILE", lineNumber);
        }
        const trackMatch = argument?.match(/^(\d{1,3})\s+(\S+)$/u);
        if (!trackMatch) {
          throw new CueSheetParseError("invalid TRACK arguments", lineNumber);
        }
        const trackType = trackMatch[2];
        if (!trackType) {
          throw new CueSheetParseError("invalid TRACK arguments", lineNumber);
        }
        currentTrack = {
          number: Number(trackMatch[1]),
          type: trackType.toUpperCase(),
          flags: [],
          isrc: null,
          performer: null,
          songwriter: null,
          title: null,
          pregapFrames: null,
          postgapFrames: null,
          indexes: [],
          rems: [],
        };
        currentFile.tracks.push(currentTrack);
        break;
      }
      case "INDEX": {
        if (!currentTrack) {
          // EAC's sheets for gaps appended to the previous track name a track, and its INDEX 00,
          // under the file that ends with its gap, and give INDEX 01 under the file that holds it.
          const previous = sheet.files.at(-2)?.tracks;
          const unfinished = previous?.at(-1);
          if (unfinished && !unfinished.indexes.some((entry) => entry.number === 1)) {
            previous?.pop();
            currentTrack = { ...unfinished, indexes: [] };
            currentFile?.tracks.push(currentTrack);
          }
        }
        if (!currentTrack) {
          throw new CueSheetParseError("INDEX requires a preceding TRACK", lineNumber);
        }
        const indexMatch = argument?.match(/^(\d{1,2})\s+(.+)$/u);
        if (!indexMatch) {
          throw new CueSheetParseError("invalid INDEX arguments", lineNumber);
        }
        const number = Number(indexMatch[1]);
        if (currentTrack.indexes.some((entry) => entry.number === number)) {
          throw new CueSheetParseError(`duplicate INDEX ${indexMatch[1]}`, lineNumber);
        }
        currentTrack.indexes.push({
          number,
          frames: parseFrames(indexMatch[2], command, lineNumber),
        });
        break;
      }
      case "PREGAP":
      case "POSTGAP": {
        if (!currentTrack) {
          throw new CueSheetParseError(`${command} requires a preceding TRACK`, lineNumber);
        }
        const frames = parseFrames(argument, command, lineNumber);
        if (command === "PREGAP") {
          currentTrack.pregapFrames = frames;
        } else {
          currentTrack.postgapFrames = frames;
        }
        break;
      }
      case "FLAGS":
        if (!currentTrack) {
          throw new CueSheetParseError("FLAGS requires a preceding TRACK", lineNumber);
        }
        currentTrack.flags = value(argument, command, lineNumber)
          .split(/\s+/u)
          .filter(Boolean)
          .map((flag) => clipText(flag, FLAG_MAX_LENGTH));
        break;
      case "ISRC":
        if (!currentTrack) {
          throw new CueSheetParseError("ISRC requires a preceding TRACK", lineNumber);
        }
        currentTrack.isrc = clipText(value(argument, command, lineNumber), ISRC_MAX_LENGTH);
        break;
      case "PERFORMER":
      case "SONGWRITER":
      case "TITLE": {
        if (!argument) {
          break;
        }
        // Rippers write `PERFORMER ""` for a track without one; an empty value is no value.
        const parsed = clipText(value(argument, command, lineNumber).trim());
        if (!parsed) {
          break;
        }
        const target = currentTrack ?? sheet;
        if (command === "PERFORMER") {
          target.performer = parsed;
        } else if (command === "SONGWRITER") {
          target.songwriter = parsed;
        } else {
          target.title = parsed;
        }
        break;
      }
      case "REM": {
        const parsed = parseRem(argument, lineNumber);
        (currentTrack?.rems ?? sheet.rems).push(parsed);
        break;
      }
      default:
        break;
    }
  }
  return sheet;
}

export interface ValidateCueSheetOptions {
  allowMultipleFiles?: boolean;
  audioOnly?: boolean;
}

export function validateCueSheet(sheet: CueSheet, options: ValidateCueSheetOptions = {}): void {
  const { allowMultipleFiles = true, audioOnly = true } = options;
  if (sheet.files.length === 0) {
    throw new CueSheetValidationError("CUE sheet has no FILE");
  }
  if (!allowMultipleFiles && sheet.files.length !== 1) {
    throw new CueSheetValidationError("multiple FILE commands are not allowed");
  }

  const filenames = new Set<string>();
  const trackNumbers = new Set<number>();
  for (const file of sheet.files) {
    const normalizedFilename = file.filename.normalize("NFC").toLocaleLowerCase("en-US");
    if (filenames.has(normalizedFilename)) {
      throw new CueSheetValidationError(`duplicate FILE ${file.filename}`);
    }
    filenames.add(normalizedFilename);
    if (file.tracks.length === 0) {
      throw new CueSheetValidationError(`FILE ${file.filename} has no TRACK`);
    }

    let previousStart = -1;
    for (const track of file.tracks) {
      if (!Number.isInteger(track.number) || track.number < 1 || track.number > 99) {
        throw new CueSheetValidationError(`invalid TRACK number ${track.number}`);
      }
      if (trackNumbers.has(track.number)) {
        throw new CueSheetValidationError(`duplicate TRACK number ${track.number}`);
      }
      trackNumbers.add(track.number);
      if (audioOnly && track.type !== "AUDIO") {
        throw new CueSheetValidationError(`unsupported TRACK type ${track.type}`);
      }

      const index01 = track.indexes.find((entry) => entry.number === 1);
      if (!index01) {
        throw new CueSheetValidationError(`TRACK ${track.number} has no INDEX 01`);
      }
      const orderedIndexes = track.indexes.toSorted((left, right) => left.number - right.number);
      let previousIndex: CueIndex | undefined;
      for (const cueIndex of orderedIndexes) {
        if (previousIndex && cueIndex.frames < previousIndex.frames) {
          throw new CueSheetValidationError(`TRACK ${track.number} INDEX times are not ordered`);
        }
        previousIndex = cueIndex;
      }
      const index00 = track.indexes.find((entry) => entry.number === 0);
      if (index00 && index00.frames > index01.frames) {
        throw new CueSheetValidationError(`TRACK ${track.number} INDEX 00 follows INDEX 01`);
      }
      if (index01.frames < previousStart) {
        throw new CueSheetValidationError(`TRACK ${track.number} starts before the previous TRACK`);
      }
      previousStart = index01.frames;
    }
  }
}

export function cueFramesToMilliseconds(frames: number): number {
  if (!Number.isSafeInteger(frames) || frames < 0) {
    throw new RangeError("frames must be a non-negative safe integer");
  }
  return Math.round((frames * 1000) / CUE_FRAMES_PER_SECOND);
}

/**
 * Where each track of a file starts and ends, so that together they cover all of it: a gap belongs
 * to the track before it, and what precedes the file's first INDEX 01, such as a hidden track, to
 * the first track.
 */
export function planCueFileTrackRanges(file: CueFile): Array<{
  track: CueTrack;
  startFrame: number;
  endFrame: number | null;
  prependSilenceFrames: number;
  appendSilenceFrames: number;
}> {
  return file.tracks.map((track, index, tracks) => {
    const index01 = track.indexes.find(({ number }) => number === 1)?.frames;
    if (index01 === undefined) {
      throw new CueSheetValidationError(`TRACK ${track.number} has no INDEX 01`);
    }
    const prependSilenceFrames = Math.min(
      index === 0 ? (track.pregapFrames ?? 0) : 0,
      MAX_SILENCE_FRAMES,
    );
    return {
      track,
      startFrame: index === 0 ? 0 : index01,
      endFrame: tracks[index + 1]?.indexes.find(({ number }) => number === 1)?.frames ?? null,
      prependSilenceFrames,
      appendSilenceFrames: Math.min(
        (track.postgapFrames ?? 0) + (tracks[index + 1]?.pregapFrames ?? 0),
        MAX_SILENCE_FRAMES - prependSilenceFrames,
      ),
    };
  });
}
