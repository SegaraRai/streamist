import { msg } from "@lingui/core/macro";
import {
  decodeCueSheet,
  detectCueSheetEncoding,
  parseCueSheet,
  resolveCueReference,
  separateCueAudioCopies,
  validateCueSheet,
  type CueSheetDecoding,
  type CueTextEncoding,
} from "@streamist/core/cue";
import { groupByAlbum, importOfCompanion, readAlbumTags } from "@streamist/core/import-plan";
import { companionFileLimit } from "@streamist/core/ingest";
import { LIMITS } from "@streamist/core/limits";
import { isLyricsFile, uploadKind } from "@streamist/core/media";

import { LocalizedError } from "#lib/i18n.ts";

import type { PlannedFile, PlannedImport } from "./upload-plan.ts";
import { createUploadSourceId } from "./upload.ts";

/** Uploads the CUE sheet and small companion files before the audio. */
const PRIORITY = {
  cueSheet: 0,
  image: 1,
  supplemental: 2,
  audio: 3,
} as const satisfies Readonly<Record<PlannedFile["kind"], number>>;

export interface PlannedSelection {
  imports: PlannedImport[];
  /** Artwork, notes, and lyrics skipped because they could not be assigned to a single album. */
  leftOut: File[];
  /** Audio skipped as a copy, in another format, of audio that a CUE sheet uses. */
  copies: File[];
}

const byPriority = (left: PlannedFile, right: PlannedFile) =>
  PRIORITY[left.kind] - PRIORITY[right.kind];

/**
 * Partitions selected files into upload bundles: one per CUE sheet, plus one per album grouped by
 * the remaining audio files' tags.
 */
export async function planSelection(
  files: readonly File[],
  chooseCueEncoding: (
    filename: string,
    decoding: CueSheetDecoding,
  ) => Promise<CueTextEncoding | null>,
): Promise<PlannedSelection> {
  const imports: PlannedImport[] = [];
  const claimed = new Set<File>();
  for (const cueFile of files.filter((file) => uploadKind(file) === "cueSheet")) {
    const bytes = await cueFile.arrayBuffer();
    const decoding = detectCueSheetEncoding(bytes);
    const textEncoding = decoding.confident
      ? decoding.encoding
      : await chooseCueEncoding(cueFile.name, decoding);
    if (!textEncoding) {
      throw new LocalizedError(msg`Import cancelled`);
    }
    const cue = parseCueSheet(decodeCueSheet(bytes, textEncoding));
    validateCueSheet(cue);
    claimed.add(cueFile);
    const audio: PlannedFile[] = [];
    for (const [cueFileIndex, section] of cue.files.entries()) {
      const resolution = resolveCueReference(
        section.filename,
        files.filter((file) => !claimed.has(file)),
      );
      if (resolution.status === "missing") {
        throw new LocalizedError(msg`CUE references an unselected file: ${section.filename}`);
      }
      if (resolution.status === "ambiguous") {
        throw new LocalizedError(
          msg`More than one selected file could replace the CUE reference “${section.filename}”: ${resolution.candidates.map((file) => file.name).join(", ")}`,
        );
      }
      audio.push({
        file: resolution.file,
        kind: "audio",
        cueReference: {
          cueFileIndex,
          cueFileName: section.filename,
        },
      });
      claimed.add(resolution.file);
    }
    imports.push({
      sourceId: createUploadSourceId(),
      files: [
        {
          file: cueFile,
          kind: "cueSheet",
          textEncoding,
        },
        ...audio,
      ],
    });
  }
  const rest = files
    // Skip empty lyrics files rather than failing the import on a zero-byte companion file.
    .filter((file) => !claimed.has(file) && !(isLyricsFile(file.name) && file.size === 0));
  const { loose, copies } = separateCueAudioCopies(
    rest.filter((file) => uploadKind(file) === "audio"),
    imports.flatMap((planned) =>
      planned.files.filter(({ kind }) => kind === "audio").map(({ file }) => file.name),
    ),
  );
  const albums = await groupByAlbum(loose, (file) =>
    readAlbumTags({
      name: file.name,
      content: file,
    }),
  );
  const [cueImport, ...otherCueImports] = imports;
  imports.push(
    ...albums.map((album) => ({
      sourceId: createUploadSourceId(),
      files: album.files.map((file): PlannedFile => ({
        file,
        kind: "audio",
      })),
    })),
  );
  // Reject selections that contain only companion files without any CUE sheet or audio.
  if (!imports.length && rest.length) {
    throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
  }
  // Assign companion files without a matching name to a single CUE sheet even when loose audio is
  // also selected.
  const companionImport =
    cueImport && !otherCueImports.length
      ? cueImport
      : imports.length === 1
        ? imports[0]
        : undefined;
  const leftOut: File[] = [];
  for (const file of rest.filter((other) => uploadKind(other) !== "audio")) {
    const target =
      importOfCompanion(imports, file.name, (planned) => planned.file.name) ?? companionImport;
    if (target) {
      target.files.push({
        file,
        kind: uploadKind(file),
      });
    } else {
      leftOut.push(file);
    }
  }
  for (const planned of imports) {
    planned.files.sort(byPriority);
  }
  for (const { file, kind } of imports.flatMap((planned) => planned.files)) {
    const limit = companionFileLimit({
      kind,
      filename: file.name,
    });
    if (limit !== null && file.size > limit) {
      throw new LocalizedError(
        limit === LIMITS.textFileBytes
          ? msg`CUE sheets and lyrics files must be 1 MB or smaller`
          : msg`Logs, notes and booklets must be 200 MB or smaller`,
      );
    }
  }
  return {
    imports,
    leftOut,
    copies,
  };
}
