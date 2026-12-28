SELECT
  (
    SELECT COUNT(DISTINCT album.id)
    FROM album_credits AS credit JOIN seen_albums AS album ON album.id = credit.album_id
    WHERE credit.artist_id = :artistId AND album.profile_id = :profileId
  ) + (
    SELECT COUNT(DISTINCT track.id)
    FROM track_credits AS credit JOIN seen_tracks AS track ON track.id = credit.track_id
    WHERE credit.artist_id = :artistId AND track.profile_id = :profileId
  ) AS count;
