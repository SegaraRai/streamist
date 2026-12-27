SELECT
  id,
  CASE
    WHEN album_id IS NOT NULL THEN 'album'
    WHEN artist_id IS NOT NULL THEN 'artist'
    ELSE 'playlist'
  END AS owner_type,
  COALESCE(album_id, artist_id, playlist_id) AS owner_id
FROM images
WHERE source_file_id = :sourceFileId;
