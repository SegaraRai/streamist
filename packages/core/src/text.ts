import { z } from "zod";

/*
 * How text is tidied before it is kept. What people and agents send is tidied by the schemas of
 * their requests, made with `lineInput` and `textInput`, so that a client that shows a change early
 * shows what the server will keep. What files say is tidied where it is read, with `clipLine`: it is
 * cut to fit, where a request is refused.
 *
 * The schemas that read what is stored leave text as it is. Otherwise a name of which nothing
 * remains would make a library unreadable, and text would change without a new revision.
 */

/** The longest title or name of what a library holds, and of a person. */
export const TEXT_MAX_LENGTH = 512;

/** The longest description or comment. */
export const LONG_TEXT_MAX_LENGTH = 20_000;

export const LYRICS_MAX_LENGTH = 200_000;
export const GENRE_MAX_LENGTH = 256;
export const TAG_NAME_MAX_LENGTH = 64;
export const USERNAME_MAX_LENGTH = 64;
export const PROFILE_NAME_MAX_LENGTH = 80;
export const DEVICE_NAME_MAX_LENGTH = 80;

/** What an account holder calls an app, the CLI or an MCP client they connected. */
export const GRANT_NAME_MAX_LENGTH = 80;

/** Text before a credit, such as " feat. ". */
export const LEADING_JOIN_MAX_LENGTH = 64;
export const ROLE_LABEL_MAX_LENGTH = 128;

/** A BCP 47 language tag. */
export const LANGUAGE_TAG_MAX_LENGTH = 35;

/** What a CUE sheet or a tag identifies a disc or a recording by. */
export const CATALOG_MAX_LENGTH = 128;
export const ISRC_MAX_LENGTH = 128;
export const CUE_FLAG_MAX_LENGTH = 64;

export const FILENAME_MAX_LENGTH = 1_024;
export const MEDIA_TYPE_MAX_LENGTH = 255;

/** Where an object is in the media bucket. */
export const OBJECT_KEY_MAX_LENGTH = 2_048;

/** Why a job failed: its code, and what a person reads. */
export const ERROR_CODE_MAX_LENGTH = 128;
export const ERROR_MESSAGE_MAX_LENGTH = 4_000;

/** What a browser says it is, of which a session keeps no more. */
export const USER_AGENT_MAX_LENGTH = 1_024;

const LINE_BREAK = /\r\n?|[\n\v\f\u0085\u2028\u2029]/gu;

/**
 * Characters that nobody sees: controls but tabs and line feeds, soft hyphens, zero-width spaces,
 * byte order marks, and those that turn the direction of the text around them. Joiners stay, as
 * emoji and some scripts are written with them.
 */
const INVISIBLE = /(?![\t\n])\p{Cc}|[\u00ad\u200b\u2060\ufeff\u202a-\u202e]/gu;

/**
 * Text without what nobody sees. Accents and voicing marks join their letters, but nothing else is
 * normalized: that would replace the older forms of kanji that names are written in.
 */
function visible(value: string): string {
  return value
    .toWellFormed()
    .replaceAll(LINE_BREAK, "\n")
    .replaceAll(INVISIBLE, "")
    .replaceAll(/\P{M}\p{M}+/gu, (letter) => letter.normalize("NFC"));
}

/** Text that goes between two names, whose spaces at the ends count. */
function joinText(value: string): string {
  return visible(value).replaceAll(/[\t\n]+/gu, " ");
}

/** A title or name: one line. A full-width space stays, as Japanese titles are set with it. */
export function oneLine(value: string): string {
  return joinText(value).replaceAll(/ {2,}/gu, " ").trim();
}

/** Text of several lines, such as lyrics, whose lines stay as they are. */
export function multiLine(value: string): string {
  return visible(value).trim();
}

/** Shortens a text from a file to what a schema takes, which counts whole characters. */
export function clipText(value: string, limit: number = TEXT_MAX_LENGTH): string {
  return value.length > limit ? Array.from(value).slice(0, limit).join("").trimEnd() : value;
}

/** A title or name from a file: one line that is not too long, or nothing. */
export function clipLine(value: string, limit: number = TEXT_MAX_LENGTH): string {
  return clipText(oneLine(value), limit);
}

/** A title or name that somebody sends. */
export const lineInput = (limit: number = TEXT_MAX_LENGTH) => optionalLineInput(limit).min(1);

/** A title or name that may be left empty. */
export const optionalLineInput = (limit: number = TEXT_MAX_LENGTH) =>
  z.string().overwrite(oneLine).max(limit);

/** Text of several lines that somebody sends. */
export const textInput = (limit: number = LONG_TEXT_MAX_LENGTH) =>
  z.string().overwrite(multiLine).max(limit);

/** Text between two names that somebody sends, such as " feat. ". */
export const joinInput = (limit: number) => z.string().overwrite(joinText).max(limit);
