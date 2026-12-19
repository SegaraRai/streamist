INSERT INTO source_file_tags (source_file_id, tags)
VALUES (:sourceFileId, :tags)
ON CONFLICT (source_file_id) DO UPDATE SET tags = excluded.tags;
