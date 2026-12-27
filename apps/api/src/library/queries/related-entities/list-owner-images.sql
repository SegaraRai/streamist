SELECT id, type, revision, updated_at
FROM records
WHERE id IN (
  SELECT id FROM images
  WHERE COALESCE(album_id, artist_id, playlist_id) IN (SELECT value FROM json_each(:idsJson))
);
