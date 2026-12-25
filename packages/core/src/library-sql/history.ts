import { PLAY_COUNTED_MILLIS, type Play } from "../playback/plays.ts";
import { bool, integer, text, type SqlTable, type SqlView } from "./columns.ts";
import type { LibrarySqlRow } from "./tables.ts";

/** What was played, for callers that may read the history; other copies lack these tables. */
export const PLAYS_SQL_TABLE = {
  name: "plays",
  primaryKey: ["id"],
  columns: [
    text("id", "one stretch of playing a track on one device"),
    text("play_id", "the same for the stretches of one play that moved between devices"),
    text("track_id", "may name a track that was deleted since"),
    text("album_id", "the track's album then"),
    text("track_title", "as it was then, like artist_name and album_title"),
    text("artist_name"),
    text("album_title"),
    text("started_at", "ISO 8601, UTC"),
    text("started_local", "the listener's clock then, YYYY-MM-DDTHH:MM:SS"),
    text("ended_at", "ISO 8601, UTC"),
    integer("listened_ms", "how long it sounded, without pauses"),
    integer("end_position_ms"),
    integer("duration_ms"),
    text("start_reason", "selected, auto, next, previous, repeat or resumed"),
    text(
      "end_reason",
      "finished, next, previous, replaced, transfer (to another device), error or interrupted",
    ),
    integer("user_queued", "1 when the listener queued it"),
    integer("shuffled"),
    text("context_kind", "album, artist, playlist, tag, library, search or tracks"),
    text("context_id"),
    text("device_id"),
    text("device_kind", "web, windows, android or cli"),
  ],
} as const satisfies SqlTable;

/** The columns of the `plays` table, in the order its rows are written. */
export const PLAY_SQL_COLUMNS: readonly string[] = PLAYS_SQL_TABLE.columns.map(({ name }) => name);

/** Totals by track. The rule for what counts lives here only: the records do not know it. */
export const TRACK_PLAYS_SQL_VIEW: SqlView = {
  name: "track_plays",
  select: `SELECT track_id, SUM(counted) AS play_count, SUM(skipped) AS skip_count,
      MIN(CASE WHEN counted THEN started_at END) AS first_played_at,
      MAX(CASE WHEN counted THEN started_at END) AS last_played_at,
      SUM(listened_ms) AS listened_ms
    FROM (
      SELECT track_id, started_at, listened_ms, counted, skipped AND NOT counted AS skipped FROM (
        SELECT track_id, MIN(started_at) AS started_at, SUM(listened_ms) AS listened_ms,
          SUM(listened_ms) > 0 AND (SUM(listened_ms) >= ${String(PLAY_COUNTED_MILLIS)}
            OR SUM(listened_ms) * 2 >= MAX(duration_ms)) AS counted,
          MAX(end_reason = 'next') AS skipped
        FROM plays GROUP BY play_id, track_id
      )
    ) GROUP BY track_id`,
  columns: [
    text("track_id"),
    integer("play_count", "plays that sounded for half of the track or for 4 minutes"),
    integer("skip_count", "plays left with Next before that"),
    text("first_played_at", "when the first play that counts began; ISO 8601, UTC"),
    text("last_played_at"),
    integer("listened_ms", "of all plays, counted or not"),
  ],
};

/** The names of the tables and views that only a copy with the history has. */
export const HISTORY_SQL_NAMES: readonly string[] = [
  PLAYS_SQL_TABLE.name,
  TRACK_PLAYS_SQL_VIEW.name,
];

/** A play's row in the `plays` table. */
export function playSqlRow(play: Play): LibrarySqlRow {
  return {
    id: play.id,
    play_id: play.playId,
    track_id: play.trackId,
    album_id: play.albumId,
    track_title: play.trackTitle,
    artist_name: play.artistName,
    album_title: play.albumTitle,
    started_at: new Date(play.startedAt).toISOString(),
    started_local: new Date(play.startedAt + play.utcOffsetMinutes * 60_000)
      .toISOString()
      .slice(0, 19),
    ended_at: new Date(play.endedAt).toISOString(),
    listened_ms: play.listenedMs,
    end_position_ms: play.endPositionMs,
    duration_ms: play.durationMs,
    start_reason: play.startReason,
    end_reason: play.endReason,
    user_queued: bool(play.userQueued),
    shuffled: bool(play.shuffled),
    context_kind: play.contextKind,
    context_id: play.contextId,
    device_id: play.deviceId,
    device_kind: play.deviceKind,
  };
}
