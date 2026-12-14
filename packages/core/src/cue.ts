/** CD audio frames per second: every CUE sheet position and frame range counts in these. */
export const CUE_FRAMES_PER_SECOND = 75;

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

export function decodeCueSheet(bytes: ArrayBuffer | ArrayBufferView): string {
  const view =
    bytes instanceof ArrayBuffer
      ? new Uint8Array(bytes)
      : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view[0] === 0xff && view[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(view);
  }
  if (view[0] === 0xfe && view[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(view);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    return new TextDecoder("shift_jis", { fatal: true }).decode(view);
  }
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
  if (!Number.isSafeInteger(minutes) || seconds >= 60 || frames >= CUE_FRAMES_PER_SECOND) {
    throw new CueSheetParseError(`invalid ${command} timestamp`, line);
  }
  return (minutes * 60 + seconds) * CUE_FRAMES_PER_SECOND + frames;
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
  return {
    key: key.toUpperCase(),
    value: match[2] === undefined ? "" : value(match[2], "REM", line),
  };
}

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

  for (const [index, originalLine] of text.split(/\r?\n/u).entries()) {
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
        currentTrack.flags = value(argument, command, lineNumber).split(/\s+/u);
        break;
      case "ISRC":
        if (!currentTrack) {
          throw new CueSheetParseError("ISRC requires a preceding TRACK", lineNumber);
        }
        currentTrack.isrc = value(argument, command, lineNumber);
        break;
      case "PERFORMER":
      case "SONGWRITER":
      case "TITLE": {
        const parsed = value(argument, command, lineNumber);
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
        throw new CueSheetParseError(`unknown command ${command}`, lineNumber);
    }
  }
  return sheet;
}

export interface ValidateCueSheetOptions {
  allowMultipleFiles?: boolean;
  audioOnly?: boolean;
}

const standardFileTypes = new Set(["AIFF", "BINARY", "MOTOROLA", "MP3", "WAVE"]);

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
    if (!standardFileTypes.has(file.type)) {
      throw new CueSheetValidationError(`unsupported FILE type ${file.type}`);
    }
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

export function planCueFileTrackRanges(file: CueFile): Array<{
  track: CueTrack;
  startFrame: number;
  endFrame: number | null;
  prependSilenceFrames: number;
  appendSilenceFrames: number;
}> {
  return file.tracks.map((track, index, tracks) => {
    const startFrame = track.indexes.find(({ number }) => number === 1)?.frames;
    if (startFrame === undefined) {
      throw new CueSheetValidationError(`TRACK ${track.number} has no INDEX 01`);
    }
    return {
      track,
      startFrame,
      endFrame: tracks[index + 1]?.indexes.find(({ number }) => number === 1)?.frames ?? null,
      prependSilenceFrames: index === 0 ? (track.pregapFrames ?? 0) : 0,
      appendSilenceFrames: (track.postgapFrames ?? 0) + (tracks[index + 1]?.pregapFrames ?? 0),
    };
  });
}
