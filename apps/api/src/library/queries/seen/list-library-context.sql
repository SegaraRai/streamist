SELECT track.id FROM seen_tracks AS track
WHERE track.profile_id = :profileId
  -- Compare with millisecond precision (ISO fractional seconds may have variable precision).
  AND COALESCE(ROUND(unixepoch(track.created_at, 'subsec') * 1000), 0) <= :startedAt
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
