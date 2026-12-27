import { z } from "zod";

import {
  TEXT_ENCODINGS,
  byteView,
  detectTextEncoding,
  type TextDecoding,
} from "../text/text-encoding.ts";
import { parseCueSheet } from "./cue.ts";

/** Supported CUE sheet text encodings, ordered by tie-breaking priority. */
export const CUE_TEXT_ENCODINGS = TEXT_ENCODINGS;

export const CueTextEncodingSchema = z.enum(CUE_TEXT_ENCODINGS);

export type CueTextEncoding = z.infer<typeof CueTextEncodingSchema>;

/** CUE sheet decoding result; callers should confirm with the user when `confident` is false. */
export type CueSheetDecoding = TextDecoding;

function parses(text: string): boolean {
  try {
    parseCueSheet(text);
    return true;
  } catch {
    return false;
  }
}

/** Detects the encoding of a CUE sheet from raw bytes and returns candidate decodings. */
export function detectCueSheetEncoding(bytes: ArrayBuffer | ArrayBufferView): CueSheetDecoding {
  return detectTextEncoding(bytes, parses);
}

/**
 * Decodes a CUE sheet using the specified encoding, or the detected encoding if omitted.
 * Throws if an explicit encoding cannot decode the bytes.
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
