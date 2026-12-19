SELECT COALESCE(SUM(byte_size), 0) AS bytes
FROM media_blobs
WHERE object_key IN (
  SELECT source.blob_object_key
  FROM source_files AS source
  JOIN entities AS entity
    ON entity.entity_type = 'sourceFile' AND entity.entity_id = source.source_file_id
  WHERE entity.deleted = 0
);
