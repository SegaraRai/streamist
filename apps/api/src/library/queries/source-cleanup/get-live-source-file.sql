SELECT source.source_id, source.kind, source.blob_object_key
FROM source_files AS source
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile'
  AND entity.entity_id = source.source_file_id
  AND entity.deleted = 0
WHERE source.source_file_id = :sourceFileId;
