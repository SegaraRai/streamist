SELECT
  source.source_file_id,
  source.kind,
  source.blob_object_key,
  source.parent_source_file_id
FROM source_files AS source
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile'
  AND entity.entity_id = source.source_file_id
  AND entity.deleted = 0
WHERE source.source_id = :sourceId;
