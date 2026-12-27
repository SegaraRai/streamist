SELECT 1 AS present
FROM source_files AS file
JOIN attachments AS attachment ON attachment.source_file_id = file.id
WHERE file.source_id = :sourceId
LIMIT 1;
