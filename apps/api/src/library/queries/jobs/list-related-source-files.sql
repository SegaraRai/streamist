SELECT source.source_file_id, source.source_id, source.filename, source.kind,
       entity.updated_at
FROM source_files AS source
JOIN entities AS entity
  ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
WHERE entity.deleted = 0
  AND source.parent_source_file_id IS NULL
  AND source.source_id IN (SELECT value FROM json_each(:sourceIdsJson))
ORDER BY entity.updated_at, source.source_file_id;
