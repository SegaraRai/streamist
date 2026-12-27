import { z } from "zod";

/*
 * Text normalization helpers and Zod input schemas. User and agent requests normalize input via
 * `lineInput` / `textInput` (rejecting overlong values) so optimistic client previews match stored
 * values. Metadata read from files is normalized and truncated via `clipLine` so long tags do not
 * block imports.
 *
 * Read schemas do not re-normalize stored values, preventing silent mutations without a revision
 * bump or read failures on legacy data.
 */

/** Maximum length for entity titles, artist/tag names, and display names. */
export const TEXT_MAX_LENGTH = 512;

/** Maximum length for descriptions and track comments. */
export const LONG_TEXT_MAX_LENGTH = 20_000;

export const LYRICS_MAX_LENGTH = 200_000;
export const GENRE_MAX_LENGTH = 256;
export const TAG_NAME_MAX_LENGTH = 64;
export const USERNAME_MAX_LENGTH = 64;
export const PROFILE_NAME_MAX_LENGTH = 80;
export const DEVICE_NAME_MAX_LENGTH = 80;

/** Maximum length for user-assigned OAuth grant names. */
export const GRANT_NAME_MAX_LENGTH = 80;

/** Maximum length for artist credit leading join strings (e.g., `" feat. "`). */
export const LEADING_JOIN_MAX_LENGTH = 64;
export const ROLE_LABEL_MAX_LENGTH = 128;

/** A BCP 47 language tag. */
export const LANGUAGE_TAG_MAX_LENGTH = 35;

/** Maximum lengths for disc catalog numbers, ISRCs, and CUE flags. */
export const CATALOG_MAX_LENGTH = 128;
export const ISRC_MAX_LENGTH = 128;
export const CUE_FLAG_MAX_LENGTH = 64;

export const FILENAME_MAX_LENGTH = 1_024;
export const MEDIA_TYPE_MAX_LENGTH = 255;

/** Maximum length for R2 object keys. */
export const OBJECT_KEY_MAX_LENGTH = 2_048;

/** Maximum lengths for job error codes and error messages. */
export const ERROR_CODE_MAX_LENGTH = 128;
export const ERROR_MESSAGE_MAX_LENGTH = 4_000;

/** Maximum length stored for browser User-Agent headers. */
export const USER_AGENT_MAX_LENGTH = 1_024;

const LINE_BREAK = /\r\n?|[\n\v\f\u0085\u2028\u2029]/gu;

/**
 * Invisible characters stripped during normalization: control chars (except tab/LF), soft hyphens,
 * zero-width spaces, BOMs, and bidi overrides. ZWJ/ZWNJ joiners are preserved for emoji and scripts.
 */
const INVISIBLE = /(?![\t\n])\p{Cc}|[\u00ad\u200b\u2060\ufeff\u202a-\u202e]/gu;

/**
 * Strips invisible characters and composes combining marks (NFC) without full-string NFC
 * normalization, which would alter CJK compatibility ideographs used in names.
 */
function visible(value: string): string {
  return value
    .toWellFormed()
    .replaceAll(LINE_BREAK, "\n")
    .replaceAll(INVISIBLE, "")
    .replaceAll(/\P{M}\p{M}+/gu, (letter) => letter.normalize("NFC"));
}

/** Normalizes a credit join string, preserving leading/trailing spaces while collapsing tabs/newlines. */
function joinText(value: string): string {
  return visible(value).replaceAll(/[\t\n]+/gu, " ");
}

/** Normalizes a single-line title or name; preserves full-width spaces used in Japanese titles. */
export function oneLine(value: string): string {
  return joinText(value).replaceAll(/ {2,}/gu, " ").trim();
}

/** Normalizes multi-line text (e.g., lyrics, descriptions) while preserving line breaks. */
export function multiLine(value: string): string {
  return visible(value).trim();
}

/** Truncates file-derived text to at most `limit` Unicode code points, trimming trailing whitespace. */
export function clipText(value: string, limit: number = TEXT_MAX_LENGTH): string {
  return value.length > limit ? Array.from(value).slice(0, limit).join("").trimEnd() : value;
}

/** Normalizes a file-derived title to a single line and truncates it to `limit` code points. */
export function clipLine(value: string, limit: number = TEXT_MAX_LENGTH): string {
  return clipText(oneLine(value), limit);
}

/** Zod schema for required single-line user input normalized via `oneLine`. */
export const lineInput = (limit: number = TEXT_MAX_LENGTH) => optionalLineInput(limit).min(1);

/** Zod schema for optional (possibly empty) single-line user input normalized via `oneLine`. */
export const optionalLineInput = (limit: number = TEXT_MAX_LENGTH) =>
  z.string().overwrite(oneLine).max(limit);

/** Zod schema for multi-line user input normalized via `multiLine`. */
export const textInput = (limit: number = LONG_TEXT_MAX_LENGTH) =>
  z.string().overwrite(multiLine).max(limit);

/** Zod schema for credit join strings normalized via `joinText`. */
export const joinInput = (limit: number) => z.string().overwrite(joinText).max(limit);
