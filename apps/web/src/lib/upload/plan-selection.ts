import { msg } from "@lingui/core/macro";
import type { CueSheetDecoding, CueTextEncoding } from "@streamist/core/cue";
import { ImportPlanError, planImport, type ImportPlanProblem } from "@streamist/core/import-plan";
import { LIMITS } from "@streamist/core/limits";

import { LocalizedError } from "#lib/i18n.ts";

import type { PlannedImport } from "./upload-plan.ts";
import { createUploadSourceId } from "./upload.ts";

export interface PlannedSelection {
  imports: PlannedImport[];
  /** Artwork, notes, and lyrics skipped because they could not be assigned to a single album. */
  leftOut: File[];
  /** Audio files skipped as alternate-format duplicates of audio referenced by a CUE sheet. */
  copies: File[];
  /** CUE sheets skipped because a more detailed one references the same audio. */
  spareCueSheets: File[];
}

/** Partitions selected files into upload bundles, prompting when a CUE sheet's encoding is ambiguous. */
export async function planSelection(
  files: readonly File[],
  chooseCueEncoding: (
    filename: string,
    decoding: CueSheetDecoding,
  ) => Promise<CueTextEncoding | null>,
): Promise<PlannedSelection> {
  try {
    const { imports, leftOut, copies, spareCueSheets } = await planImport(
      files.map((content) => ({
        name: content.name,
        content,
      })),
      {
        async cueEncoding(name, decoding) {
          const encoding = decoding.confident
            ? decoding.encoding
            : await chooseCueEncoding(name, decoding);
          if (!encoding) {
            throw new LocalizedError(msg`Import cancelled`);
          }
          return encoding;
        },
      },
    );
    return {
      imports: imports.map((planned) => ({
        sourceId: createUploadSourceId(),
        files: planned.files.map(({ file, ...rest }) => ({
          ...rest,
          file: file.content,
        })),
      })),
      leftOut: leftOut.map(({ content }) => content),
      copies: copies.map(({ content }) => content),
      spareCueSheets: spareCueSheets.map(({ content }) => content),
    };
  } catch (error) {
    throw error instanceof ImportPlanError
      ? new LocalizedError(problemMessage(error.problem))
      : error;
  }
}

function problemMessage(problem: ImportPlanProblem) {
  switch (problem.type) {
    case "noAudio":
      return msg`Select at least one audio file with artwork and notes.`;
    case "missingCueAudio":
      return msg`CUE references an unselected file: ${problem.reference}`;
    case "ambiguousCueAudio":
      return msg`More than one selected file could replace the CUE reference “${problem.reference}”: ${problem.candidates.join(", ")}`;
  }
  return problem.limit === LIMITS.textFileBytes
    ? msg`CUE sheets and lyrics files must be 1 MB or smaller`
    : msg`Logs, notes and booklets must be 200 MB or smaller`;
}
