import { z } from "zod";

import {
  TEXT_ENCODINGS,
  byteView,
  detectTextEncoding,
  type TextDecoding,
  type TextReading,
} from "../text/text-encoding.ts";
import { parseCueSheet } from "./cue.ts";

/** Text encodings a CUE sheet may be written in, in the order a tie is settled. */
export const CUE_TEXT_ENCODINGS = TEXT_ENCODINGS;

export const CueTextEncodingSchema = z.enum(CUE_TEXT_ENCODINGS);

export type CueTextEncoding = z.infer<typeof CueTextEncodingSchema>;

export type CueSheetReading = TextReading;

/** How a CUE sheet reads. Ask before trusting one that is not confident. */
export type CueSheetDecoding = TextDecoding;

function parses(text: string): boolean {
  try {
    parseCueSheet(text);
    return true;
  } catch {
    return false;
  }
}

/** Reads a CUE sheet whose encoding is not known. */
export function detectCueSheetEncoding(bytes: ArrayBuffer | ArrayBufferView): CueSheetDecoding {
  return detectTextEncoding(bytes, parses);
}

/**
 * The text of a CUE sheet: in the given encoding, or in the one detection picks. A given encoding
 * that cannot read the bytes throws.
 */
export function decodeCueSheet(
  bytes: ArrayBuffer | ArrayBufferView,
  encoding?: CueTextEncoding | null,
): string {
  const view = byteView(bytes);
  if (!encoding) {
    return detectCueSheetEncoding(view).text;
  }
  return new TextDecoder(encoding, { fatal: true }).decode(view);
}
