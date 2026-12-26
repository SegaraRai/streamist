SELECT 1 AS present
FROM source_files AS source
JOIN entities AS attachment
  ON attachment.entity_type = 'attachment' AND attachment.deleted = 0
  AND json_extract(attachment.payload, '$.sourceFileId') = +source.source_file_id
WHERE source.source_id = :sourceId
LIMIT 1;
