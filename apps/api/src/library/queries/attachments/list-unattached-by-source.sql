SELECT file.id AS source_file_id, file.filename, file.kind
FROM source_files AS file
WHERE file.source_id = :sourceId
  AND file.kind = 'supplemental'
  AND NOT EXISTS (SELECT 1 FROM attachments AS attachment WHERE attachment.source_file_id = file.id)
ORDER BY file.filename, file.id;
