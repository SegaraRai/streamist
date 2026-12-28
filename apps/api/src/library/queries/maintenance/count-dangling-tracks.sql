SELECT
  (
    SELECT COUNT(*) FROM tracks
    WHERE NOT EXISTS (SELECT 1 FROM albums WHERE albums.id = tracks.album_id)
  ) AS without_album,
  (
    SELECT COUNT(DISTINCT track_id) FROM track_credits
    WHERE NOT EXISTS (SELECT 1 FROM artists WHERE artists.id = track_credits.artist_id)
  ) AS without_artist;
