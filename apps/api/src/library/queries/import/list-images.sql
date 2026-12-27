SELECT
  CASE
    WHEN album_id IS NOT NULL THEN 'album'
    WHEN artist_id IS NOT NULL THEN 'artist'
    ELSE 'playlist'
  END AS owner_type,
  COALESCE(album_id, artist_id, playlist_id) AS owner_id,
  id AS image_id
FROM images;
