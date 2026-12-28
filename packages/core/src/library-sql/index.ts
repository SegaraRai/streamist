/**
 * Read-only SQL projection of the library for agent queries and exports. Tables mirror the
 * caller's profile-scoped public snapshot plus {@link LibrarySqlExtras}.
 * Inherited fields (such as a track's album release date or album tags) are computed in views
 * so updating one entity only rewrites that entity's own rows.
 */

export { HISTORY_SQL_NAMES, PLAY_SQL_COLUMNS, playSqlRow } from "./history.ts";
export * from "./result.ts";
export * from "./rows.ts";
export * from "./schema.ts";
export * from "./statement.ts";
export * from "./tables.ts";
export * from "./views.ts";
