INSERT INTO images(
  id, album_id, artist_id, playlist_id, source_file_id, name, role, width, height,
  palette_json, placeholder, created_at
) VALUES (
  :id, :albumId, :artistId, :playlistId, :sourceFileId, :name, :role, :width, :height,
  :paletteJson, :placeholder, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  album_id = excluded.album_id,
  artist_id = excluded.artist_id,
  playlist_id = excluded.playlist_id,
  source_file_id = excluded.source_file_id,
  name = excluded.name,
  role = excluded.role,
  width = excluded.width,
  height = excluded.height,
  palette_json = excluded.palette_json,
  placeholder = excluded.placeholder;
