INSERT OR IGNORE INTO plays (
  id, play_id, profile_id, track_id, album_id, track_title, artist_name, album_title,
  started_at, utc_offset_minutes, ended_at, received_at, listened_ms, end_position_ms,
  duration_ms, start_reason, end_reason, user_queued, shuffled, context_kind, context_id,
  device_id, device_kind
)
VALUES (
  :id, :playId, :profileId, :trackId, :albumId, :trackTitle, :artistName, :albumTitle,
  :startedAt, :utcOffsetMinutes, :endedAt, :receivedAt, :listenedMs, :endPositionMs,
  :durationMs, :startReason, :endReason, :userQueued, :shuffled, :contextKind, :contextId,
  :deviceId, :deviceKind
);
