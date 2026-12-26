SELECT source.source_file_id, source.filename, source.kind
FROM source_files AS source
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
WHERE entity.deleted = 0
  AND source.source_id = :sourceId
  AND source.kind = 'supplemental'
  AND NOT EXISTS (
    SELECT 1 FROM entities AS attachment
    WHERE attachment.entity_type = 'attachment' AND attachment.deleted = 0
      AND json_extract(attachment.payload, '$.sourceFileId') = +source.source_file_id
  )
ORDER BY source.filename, source.source_file_id;
