SELECT id, album_id, source_file_id, name, created_at
FROM attachments
WHERE id IN (SELECT value FROM json_each(:idsJson));
