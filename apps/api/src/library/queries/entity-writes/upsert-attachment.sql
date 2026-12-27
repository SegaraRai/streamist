INSERT INTO attachments(
  id, album_id, source_file_id, name, created_at
) VALUES (
  :id, :albumId, :sourceFileId, :name, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  album_id = excluded.album_id,
  source_file_id = excluded.source_file_id,
  name = excluded.name;
