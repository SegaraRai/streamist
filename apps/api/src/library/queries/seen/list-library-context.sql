SELECT track.id FROM seen_tracks AS track
WHERE track.profile_id = :profileId
  -- To the millisecond, which the fraction of a second is not.
  AND COALESCE(ROUND(unixepoch(track.created_at, 'subsec') * 1000), 0) <= :startedAt
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
