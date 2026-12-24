-- A play that moved between devices is listed once, where it began.
-- The unary plus has SQLite find the stretches by their play instead of reading all earlier plays.
SELECT
  first.seq,
  first.play_id,
  first.track_id,
  first.track_title,
  first.artist_name,
  first.started_at,
  first.duration_ms,
  first.device_kind,
  (
    SELECT SUM(stretch.listened_ms)
    FROM plays AS stretch
    WHERE stretch.profile_id = first.profile_id AND stretch.play_id = first.play_id
  ) AS listened_ms
FROM plays AS first
WHERE first.profile_id = :profileId
  AND first.started_at <= :startedAt
  AND (first.started_at < :startedAt OR first.seq < :seq)
  AND NOT EXISTS (
    SELECT 1
    FROM plays AS earlier
    WHERE earlier.profile_id = first.profile_id
      AND earlier.play_id = first.play_id
      AND (
        +earlier.started_at < first.started_at
        OR (earlier.started_at = first.started_at AND earlier.seq < first.seq)
      )
  )
ORDER BY first.started_at DESC, first.seq DESC
LIMIT :limit;
