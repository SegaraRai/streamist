SELECT track.id FROM seen_tracks AS track
WHERE track.profile_id = :profileId AND track.id IN (
  SELECT track_id FROM track_credits WHERE artist_id = :id
  UNION ALL
  SELECT made.id FROM album_credits AS credit JOIN tracks AS made ON made.album_id = credit.album_id
  WHERE credit.artist_id = :id
)
ORDER BY track.album_id, track.disc_number, track.track_number, track.id LIMIT :limit OFFSET :offset;
