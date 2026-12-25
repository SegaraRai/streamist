/**
 * The library as SQL tables, for read-only queries by agents and for exports. The tables hold
 * only what the public snapshot holds, and {@link TrackTexts} of its tracks, so they show exactly
 * what the caller's profile sees.
 * Values that depend on another record, such as a track's release date inherited from its album
 * or the tags it inherits, come from the views, so a change to one record rewrites only its rows.
 */

export { HISTORY_SQL_NAMES, PLAY_SQL_COLUMNS, playSqlRow } from "./history.ts";
export * from "./result.ts";
export * from "./rows.ts";
export * from "./schema.ts";
export * from "./statement.ts";
export * from "./tables.ts";
export * from "./views.ts";
