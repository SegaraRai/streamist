SELECT id, album_id, artist_id, playlist_id, source_file_id, name, role, width, height, palette_json,
  placeholder, created_at
FROM images
WHERE id IN (SELECT value FROM json_each(:idsJson));
