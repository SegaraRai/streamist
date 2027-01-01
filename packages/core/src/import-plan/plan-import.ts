import {
  decodeCueSheet,
  detectCueSheetEncoding,
  matchCueSheetDecoding,
  type CueSheetDecoding,
  type CueTextEncoding,
} from "../cue/cue-encoding.ts";
import { compareCueDetail, resolveCueReference } from "../cue/cue-selection.ts";
import { parseCueSheet, validateCueSheet, type CueSheet } from "../cue/cue.ts";
import { companionFileLimit } from "../ingest/media.ts";
import { fileStem, uploadKind, type SourceFileKind } from "../media/upload-formats.ts";
import { groupByAlbum } from "./album-groups.ts";
import { readAlbumTags } from "./album-tags.ts";

/** Upload order priority: CUE sheets and companion files before audio. */
const PRIORITY = {
  cueSheet: 0,
  image: 1,
  supplemental: 2,
  audio: 3,
} as const satisfies Readonly<Record<SourceFileKind, number>>;

/** Local file candidate for import; content is read lazily only as needed for planning. */
export interface ImportFile {
  name: string;
  content: Blob;
}

export interface PlannedImportFile<T> {
  file: T;
  kind: SourceFileKind;
  /** `FILE` entry in the import's CUE sheet that this audio file resolves. */
  cueReference?: {
    cueFileIndex: number;
    cueFileName: string;
  };
  /** Text encoding used to decode the CUE sheet. */
  textEncoding?: CueTextEncoding;
}

/** Files to import as one album: a CUE sheet with its audio, or loose audio files. */
export interface ImportPlanEntry<T> {
  /** Album title from the CUE sheet, or from file tags when loose audio was split into multiple albums. */
  title: string | null;
  /** Files in upload order: CUE sheet, companion files, then audio. */
  files: PlannedImportFile<T>[];
}

export interface ImportPlan<T> {
  imports: ImportPlanEntry<T>[];
  /** Companion files that could not be assigned to a specific import when multiple imports exist. */
  leftOut: T[];
  /** Audio files skipped as alternate-format duplicates of audio referenced by a CUE sheet. */
  copies: T[];
  /** CUE sheets skipped because a more detailed one references the same audio. */
  spareCueSheets: T[];
}

export type ImportPlanProblem =
  | {
      type: "noAudio";
    }
  | {
      type: "missingCueAudio";
      cueSheet: string;
      reference: string;
    }
  | {
      type: "ambiguousCueAudio";
      cueSheet: string;
      reference: string;
      candidates: string[];
    }
  | {
      type: "tooLarge";
      filename: string;
      limit: number;
    };

/** Error thrown when a file selection cannot be imported; callers format `problem` for display. */
export class ImportPlanError extends Error {
  override name = "ImportPlanError";
  readonly problem: ImportPlanProblem;

  constructor(problem: ImportPlanProblem) {
    super(`Cannot plan the import: ${problem.type}`);
    this.problem = problem;
  }
}

/**
 * Plans imports for files selected together or located in the same directory:
 *
 * - Each CUE sheet creates an import with its referenced audio files. When several reference the same
 *   audio, only the most detailed one is used.
 * - Remaining audio is grouped into one import per album by file tags, skipping alternate-format
 *   duplicates of CUE-referenced audio.
 * - Artwork, logs, notes, and lyrics attach to the import with a matching filename stem, or fall back
 *   to the sole CUE sheet or sole import. Empty companion files are ignored.
 */
export async function planImport<T extends ImportFile>(
  files: readonly T[],
  options: {
    /** Resolves a CUE sheet's text encoding; may prompt the user or throw to cancel. */
    cueEncoding: (
      name: string,
      decoding: CueSheetDecoding,
    ) => CueTextEncoding | Promise<CueTextEncoding>;
    /** Group all loose audio into a single import without reading album tags. */
    oneAlbum?: boolean | undefined;
  },
): Promise<ImportPlan<T>> {
  const candidates = files.map((file) => {
    const named = {
      name: file.name,
      type: file.content.type,
    };
    return {
      ...named,
      file,
      kind: uploadKind(named),
    };
  });
  const cueSheets = await Promise.all(
    candidates
      .filter(({ kind }) => kind === "cueSheet")
      .map(async ({ file }) => {
        const bytes = new Uint8Array(await file.content.arrayBuffer());
        const decoding = matchCueSheetDecoding(detectCueSheetEncoding(bytes), candidates);
        return {
          file,
          bytes,
          decoding,
          cue: parseCueSheet(decoding.text),
        };
      }),
  );
  // Deduplicate using detected encodings first to avoid prompting for CUE sheets that will be skipped.
  const confirmed = [];
  for (const { file, bytes, decoding } of mostDetailed(cueSheets)) {
    const textEncoding = await options.cueEncoding(file.name, decoding);
    confirmed.push({
      file,
      textEncoding,
      cue: parseCueSheet(decodeCueSheet(bytes, textEncoding)),
    });
  }
  // Re-check after confirming encodings, in case two CUE sheets now resolve to the same audio.
  const used = mostDetailed(confirmed);
  const imports: ImportPlanEntry<T>[] = [];
  const claimed = new Set<T>();
  for (const { file: cueSheet, textEncoding, cue } of used) {
    validateCueSheet(cue);
    const planned: PlannedImportFile<T>[] = [
      {
        file: cueSheet,
        kind: "cueSheet",
        textEncoding,
      },
    ];
    for (const [cueFileIndex, { filename }] of cue.files.entries()) {
      const match = resolveCueReference(
        filename,
        candidates.filter(({ file }) => !claimed.has(file)),
      );
      if (match.status === "missing") {
        throw new ImportPlanError({
          type: "missingCueAudio",
          cueSheet: cueSheet.name,
          reference: filename,
        });
      }
      if (match.status === "ambiguous") {
        throw new ImportPlanError({
          type: "ambiguousCueAudio",
          cueSheet: cueSheet.name,
          reference: filename,
          candidates: match.candidates.map(({ name }) => name),
        });
      }
      const { file } = match.file;
      claimed.add(file);
      planned.push({
        file,
        kind: "audio",
        cueReference: {
          cueFileIndex,
          cueFileName: filename,
        },
      });
    }
    imports.push({
      title: cue.title,
      files: planned,
    });
  }

  const cueStems = new Set([...claimed].map(({ name }) => fileStem(name)));
  const { loose = [], copies = [] } = Object.groupBy(
    candidates
      .filter(({ file, kind }) => kind === "audio" && !claimed.has(file))
      .map(({ file }) => file),
    // Importing an alternate-format duplicate would add the CUE sheet's recording again as a single track.
    ({ name }) => (cueStems.has(fileStem(name)) ? "copies" : "loose"),
  );
  const albums =
    options.oneAlbum && loose.length > 0
      ? [{ title: null, files: loose }]
      : await groupByAlbum(loose, readAlbumTags);
  const [cueImport, ...otherCueImports] = imports;
  imports.push(
    ...albums.map((album) => ({
      title: albums.length > 1 ? album.title : null,
      files: album.files.map((file): PlannedImportFile<T> => ({
        file,
        kind: "audio",
      })),
    })),
  );
  if (!imports.length) {
    throw new ImportPlanError({
      type: "noAudio",
    });
  }

  const byStem = importsByStem(imports);
  // Unmatched companion files attach to a sole CUE sheet even when loose audio is also present.
  const fallback =
    cueImport && !otherCueImports.length
      ? cueImport
      : imports.length === 1
        ? imports[0]
        : undefined;
  const leftOut: T[] = [];
  for (const { file, kind } of candidates) {
    if ((kind !== "image" && kind !== "supplemental") || file.content.size === 0) {
      continue;
    }
    const target = byStem.get(fileStem(file.name)) ?? fallback;
    if (target) {
      target.files.push({
        file,
        kind,
      });
    } else {
      leftOut.push(file);
    }
  }
  for (const planned of imports) {
    planned.files.sort((left, right) => PRIORITY[left.kind] - PRIORITY[right.kind]);
    for (const { file, kind } of planned.files) {
      const limit = companionFileLimit({
        kind,
        filename: file.name,
      });
      if (limit !== null && file.content.size > limit) {
        throw new ImportPlanError({
          type: "tooLarge",
          filename: file.name,
          limit,
        });
      }
    }
  }
  return {
    imports,
    leftOut,
    copies,
    spareCueSheets: cueSheets
      .map(({ file }) => file)
      .filter((file) => !used.some((own) => own.file === file)),
  };
}

/**
 * Selects CUE sheets to import in original order, excluding those superseded by a more detailed
 * sheet referencing the same audio (matched by filename stem, ignoring extension).
 */
function mostDetailed<S extends { cue: CueSheet }>(cueSheets: readonly S[]): S[] {
  const used = new Set<S>();
  const stems = new Set<string>();
  for (const cueSheet of cueSheets.toSorted((left, right) =>
    compareCueDetail(left.cue, right.cue),
  )) {
    const own = cueSheet.cue.files.map(({ filename }) => fileStem(filename));
    if (own.some((stem) => stems.has(stem))) {
      continue;
    }
    used.add(cueSheet);
    for (const stem of own) {
      stems.add(stem);
    }
  }
  return cueSheets.filter((cueSheet) => used.has(cueSheet));
}

/** Maps filename stems of CUE sheets and audio files to their corresponding import entry. */
function importsByStem<T extends ImportFile>(imports: readonly ImportPlanEntry<T>[]) {
  const byStem = new Map<string, ImportPlanEntry<T>>();
  for (const planned of imports) {
    for (const { file } of planned.files) {
      const stem = fileStem(file.name);
      if (!byStem.has(stem)) {
        byStem.set(stem, planned);
      }
    }
  }
  return byStem;
}
