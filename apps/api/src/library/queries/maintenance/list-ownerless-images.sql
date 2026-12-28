SELECT image.id
FROM images AS image
WHERE NOT EXISTS (SELECT 1 FROM albums WHERE albums.id = image.album_id)
  AND NOT EXISTS (SELECT 1 FROM artists WHERE artists.id = image.artist_id)
  AND NOT EXISTS (SELECT 1 FROM playlists WHERE playlists.id = image.playlist_id);
