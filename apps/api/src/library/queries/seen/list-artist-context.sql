SELECT track.id FROM seen_tracks AS track
WHERE track.profile_id = :profileId
  AND track.id IN (
    SELECT track_id FROM track_credits
    WHERE artist_id = :artistId
      AND role IN (SELECT value FROM json_each(:performingRolesJson))
    UNION ALL
    SELECT made.id FROM album_credits AS credit JOIN tracks AS made ON made.album_id = credit.album_id
    WHERE credit.artist_id = :artistId AND credit.role = 'primary'
  )
  -- Compare with millisecond precision (ISO fractional seconds may have variable precision).
  AND COALESCE(ROUND(unixepoch(track.created_at, 'subsec') * 1000), 0) <= :startedAt
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
