UPDATE source_files
SET blob_object_key = NULL
WHERE blob_object_key = :objectKey
  AND EXISTS (
    SELECT 1
    FROM entities
    WHERE entity_type = 'sourceFile'
      AND entity_id = source_files.source_file_id
      AND deleted = 1
  );
