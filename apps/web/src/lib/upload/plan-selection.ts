import { msg } from "@lingui/core/macro";
import {
  decodeCueSheet,
  detectCueSheetEncoding,
  parseCueSheet,
  resolveCueReference,
  validateCueSheet,
  type CueSheetDecoding,
  type CueTextEncoding,
} from "@streamist/core/cue";
import { companionFileLimit } from "@streamist/core/ingest";
import { LIMITS } from "@streamist/core/limits";
import { isLyricsFile, uploadKind } from "@streamist/core/media";

import { LocalizedError } from "#lib/i18n.ts";

import type { PlannedFile, PlannedImport } from "./upload-plan.ts";
import { createUploadSourceId } from "./upload.ts";

/** Partitions selected files into upload bundles: one per CUE sheet plus one for remaining files. */
export async function planSelection(
  files: readonly File[],
  chooseCueEncoding: (
    filename: string,
    decoding: CueSheetDecoding,
  ) => Promise<CueTextEncoding | null>,
): Promise<PlannedImport[]> {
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
  const rest: PlannedFile[] = files
    // Skip empty lyrics files rather than failing the import on a zero-byte companion file.
    .filter((file) => !claimed.has(file) && !(isLyricsFile(file.name) && file.size === 0))
    .map((file) => ({
      file,
      kind: uploadKind(file),
    }));
  const [only] = imports;
  if (only && imports.length === 1) {
    // Attach non-audio companion files to a single CUE sheet import, placed before its audio files.
    const companions = rest.filter(({ kind }) => kind !== "audio");
    only.files.splice(1, 0, ...companions.toSorted(byPriority));
    rest.splice(0, rest.length, ...rest.filter(({ kind }) => kind === "audio"));
  }
  for (const { file, kind } of [...imports.flatMap((planned) => planned.files), ...rest]) {
    const limit = companionFileLimit({ kind, filename: file.name });
    if (limit !== null && file.size > limit) {
      throw new LocalizedError(
        limit === LIMITS.textFileBytes
          ? msg`CUE sheets and lyrics files must be 1 MB or smaller`
          : msg`Logs, notes and booklets must be 200 MB or smaller`,
      );
    }
  }
  if (rest.length) {
    if (!rest.some(({ kind }) => kind === "audio")) {
      throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
    }
    imports.push({
      sourceId: createUploadSourceId(),
      files: rest.toSorted(byPriority),
    });
  }
  return imports;
}

const priority: Record<PlannedFile["kind"], number> = {
  image: 0,
  supplemental: 1,
  cueSheet: 2,
  audio: 3,
};
const byPriority = (left: PlannedFile, right: PlannedFile) =>
  priority[left.kind] - priority[right.kind];
